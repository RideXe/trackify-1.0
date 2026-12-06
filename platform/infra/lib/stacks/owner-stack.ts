import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import { CorsHttpMethod, HttpApi, HttpMethod, type CfnStage } from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpJwtAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import {
  AccountRecovery,
  CfnUserPoolGroup,
  Mfa,
  UserPool,
  type UserPoolClient,
} from 'aws-cdk-lib/aws-cognito';
import { Architecture, Runtime } from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import type { Construct } from 'constructs';
import type { EnvConfig } from '../config';
import type { DataStack } from './data-stack';
import type { IdentityStack } from './identity-stack';

export interface OwnerStackProps extends StackProps {
  config: EnvConfig;
  data: DataStack;
  /** The customer pool: the owner API creates, disables and enables customer admins in it. */
  identity: IdentityStack;
  platformPath: string;
}

/** Same names as OWNER_ROLES in packages/domain/src/owner.ts; lower precedence wins in Cognito. */
const OWNER_GROUPS = [
  { name: 'owner-super', precedence: 0, description: 'Everything, including managing owners' },
  { name: 'owner-sales', precedence: 10, description: 'Organisations and plans; view everything' },
  { name: 'owner-support', precedence: 20, description: 'View everything; change nothing' },
] as const;

/**
 * Sign-in and API for platform owners (the Trackify team), kept apart from customers: its own user
 * pool, its own HTTP API and its own authorizer. A customer token fails OwnerApi's authorizer with
 * 401 (different issuer), and no owner route exists on FleetApi. See docs/owner-console-plan.md.
 */
export class OwnerStack extends Stack {
  readonly userPool: UserPool;
  readonly client: UserPoolClient;
  readonly api: HttpApi;

  constructor(scope: Construct, id: string, props: OwnerStackProps) {
    super(scope, id, props);
    const { config } = props;

    this.userPool = new UserPool(this, 'OwnerUsers', {
      // Owners are created by the owner-admin tool or another super owner, never by sign-up.
      selfSignUpEnabled: false,
      signInAliases: { email: true },
      // Owner@Example.com and owner@example.com are one person, never two owners.
      signInCaseSensitive: false,
      autoVerify: { email: true },
      accountRecovery: AccountRecovery.EMAIL_ONLY,
      // Required in every environment, dev included: an owner can change any organisation, so a
      // leaked password alone must never be enough. Authenticator apps only; SMS can be hijacked
      // by SIM swap and costs money per message.
      mfa: Mfa.REQUIRED,
      mfaSecondFactor: { sms: false, otp: true },
      passwordPolicy: {
        minLength: 12,
        requireDigits: true,
        requireLowercase: true,
        requireUppercase: true,
      },
      removalPolicy: config.envName === 'prod' ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
    });
    // Groups mirror the role for the console's convenience; the API trusts only the owner record.
    for (const group of OWNER_GROUPS) {
      new CfnUserPoolGroup(this, `Group-${group.name}`, {
        userPoolId: this.userPool.userPoolId,
        groupName: group.name,
        description: group.description,
        precedence: group.precedence,
      });
    }
    this.client = this.userPool.addClient('OwnerConsoleClient', {
      // A browser app cannot keep a secret; SRP never sends the password itself.
      generateSecret: false,
      preventUserExistenceErrors: true,
      authFlows: { userSrp: true },
      accessTokenValidity: Duration.hours(1),
      idTokenValidity: Duration.hours(1),
      // Shorter than the customer dashboard's 30 days: owners sign in again at least twice a day.
      refreshTokenValidity: Duration.hours(12),
    });

    const handler = new NodejsFunction(this, 'OwnerApiHandler', {
      entry: `${props.platformPath}/services/owner-api/src/handler.ts`,
      runtime: Runtime.NODEJS_24_X,
      architecture: Architecture.ARM_64,
      memorySize: 256,
      timeout: Duration.seconds(15),
      environment: {
        CORE_TABLE: props.data.core.tableName,
        // For creating and suspending customer organisations' admins (#6, #7).
        CUSTOMER_USER_POOL_ID: props.identity.userPool.userPoolId,
      },
      logGroup: new LogGroup(this, 'OwnerApiLogs', { retention: RetentionDays.ONE_MONTH }),
      bundling: { minify: true, sourceMap: true },
    });
    // Only what the owner console needs: the Core table (owners, plans, organisations) and three
    // admin calls on the customer pool. Nothing on the owner pool: owners are managed by the tool.
    props.data.core.grantReadWriteData(handler);
    props.identity.userPool.grant(
      handler,
      'cognito-idp:AdminCreateUser',
      'cognito-idp:AdminDisableUser',
      'cognito-idp:AdminEnableUser',
    );

    // Bound to this pool and this client only: customer tokens carry another issuer and audience.
    const authorizer = new HttpJwtAuthorizer(
      'OwnerAuthorizer',
      `https://cognito-idp.${this.region}.amazonaws.com/${this.userPool.userPoolId}`,
      { jwtAudience: [this.client.userPoolClientId] },
    );
    const origins = [
      ...new Set([
        ...(config.ownerConsoleUrl ? [config.ownerConsoleUrl] : []),
        ...(config.envName === 'dev' ? ['http://localhost:5174'] : []),
      ]),
    ];
    this.api = new HttpApi(this, 'OwnerApi', {
      description: 'Trackify owner console API (owner user pool only)',
      // No origin configured (prod before the console is hosted): no browser may call it.
      ...(origins.length && {
        corsPreflight: {
          allowOrigins: origins,
          allowHeaders: ['authorization', 'content-type'],
          allowMethods: [
            CorsHttpMethod.GET,
            CorsHttpMethod.POST,
            CorsHttpMethod.PATCH,
            CorsHttpMethod.PUT,
            CorsHttpMethod.DELETE,
            CorsHttpMethod.OPTIONS,
          ],
          maxAge: Duration.hours(1),
        },
      }),
    });
    // A handful of people use this API: a low ceiling stops a runaway script, not real use.
    const stage = this.api.defaultStage?.node.defaultChild as CfnStage | undefined;
    stage?.addPropertyOverride('DefaultRouteSettings', {
      ThrottlingRateLimit: 20,
      ThrottlingBurstLimit: 40,
    });
    // One invoke permission for the API rather than one per route, as on FleetApi; routes are
    // added below as later tasks land. Every route uses the owner authorizer: none is public.
    const integration = new HttpLambdaIntegration('OwnerApiIntegration', handler, {
      scopePermissionToRoute: false,
    });
    this.api.addRoutes({
      path: '/owner/me',
      methods: [HttpMethod.GET],
      integration,
      authorizer,
    });

    // No CloudWatch alarms yet: the account already uses its 10 free ones, and a handful of owners
    // notice a failing console at once. Add them with #5 if the console needs them.
    new CfnOutput(this, 'OwnerUserPoolId', { value: this.userPool.userPoolId });
    new CfnOutput(this, 'OwnerUserPoolClientId', { value: this.client.userPoolClientId });
    new CfnOutput(this, 'OwnerApiUrl', { value: this.api.apiEndpoint });
  }
}
