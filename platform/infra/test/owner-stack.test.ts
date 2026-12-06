import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../lib/config';
import { DataStack } from '../lib/stacks/data-stack';
import { IdentityStack } from '../lib/stacks/identity-stack';
import { OwnerStack } from '../lib/stacks/owner-stack';

const DEV = { env: 'dev', account: '123456789012', alertEmail: 'alerts@example.com' };
const templates = new Map<string, Template>();

/** Bundling the Lambda takes seconds, so each context is synthesized once. */
function synthesize(context: Record<string, string> = DEV) {
  const key = JSON.stringify(context);
  const cached = templates.get(key);
  if (cached) return cached;
  const app = new App();
  const config = loadConfig((name) => context[name]);
  const template = Template.fromStack(
    new OwnerStack(app, 'Owner', {
      config,
      data: new DataStack(app, 'Data', { config }),
      identity: new IdentityStack(app, 'Identity', { config }),
      platformPath: new URL('../..', import.meta.url).pathname,
    }),
  );
  templates.set(key, template);
  return template;
}

const statements = (template: Template) =>
  Object.values(template.findResources('AWS::IAM::Policy')).flatMap(
    (policy) =>
      (policy as { Properties: { PolicyDocument: { Statement: Array<Record<string, unknown>> } } })
        .Properties.PolicyDocument.Statement,
  );
const actionsOf = (statement: Record<string, unknown>) =>
  ([] as string[]).concat(statement.Action as string | string[]);

describe('OwnerStack user pool', () => {
  it('requires authenticator-app MFA and has no self sign-up, even in dev', () => {
    const template = synthesize();
    template.resourceCountIs('AWS::Cognito::UserPool', 1);
    template.hasResourceProperties('AWS::Cognito::UserPool', {
      MfaConfiguration: 'ON',
      EnabledMfas: ['SOFTWARE_TOKEN_MFA'],
      AdminCreateUserConfig: { AllowAdminCreateUserOnly: true },
      AutoVerifiedAttributes: ['email'],
      UsernameAttributes: ['email'],
      Policies: {
        PasswordPolicy: Match.objectLike({
          MinimumLength: 12,
          RequireNumbers: true,
          RequireLowercase: true,
          RequireUppercase: true,
        }),
      },
    });
    // SMS is off, so no role for sending text messages exists.
    const pool = Object.values(template.findResources('AWS::Cognito::UserPool'))[0] as {
      Properties: Record<string, unknown>;
      DeletionPolicy: string;
    };
    expect(pool.Properties.EnabledMfas).not.toContain('SMS_MFA');
    expect(pool.Properties.SmsConfiguration).toBeUndefined();
    expect(pool.DeletionPolicy).toBe('Delete');
  });

  it('keeps the pool when the prod stack is removed', () => {
    const template = synthesize({
      ...DEV,
      env: 'prod',
      dashboardUrl: 'https://fleet.example.com',
      ownerConsoleUrl: 'https://owner.example.com',
    });
    template.hasResource('AWS::Cognito::UserPool', {
      DeletionPolicy: 'Retain',
      Properties: Match.objectLike({ MfaConfiguration: 'ON' }),
    });
  });

  it('has a group for each owner role', () => {
    const template = synthesize();
    template.resourceCountIs('AWS::Cognito::UserPoolGroup', 3);
    for (const name of ['owner-super', 'owner-sales', 'owner-support'])
      template.hasResourceProperties('AWS::Cognito::UserPoolGroup', { GroupName: name });
  });

  it('gives the console a secretless SRP client with short-lived tokens', () => {
    synthesize().hasResourceProperties('AWS::Cognito::UserPoolClient', {
      GenerateSecret: false,
      PreventUserExistenceErrors: 'ENABLED',
      ExplicitAuthFlows: ['ALLOW_USER_SRP_AUTH', 'ALLOW_REFRESH_TOKEN_AUTH'],
      AccessTokenValidity: 60,
      IdTokenValidity: 60,
      RefreshTokenValidity: 720,
      TokenValidityUnits: { AccessToken: 'minutes', IdToken: 'minutes', RefreshToken: 'minutes' },
    });
  });
});

describe('OwnerApi', () => {
  it('checks tokens against the owner pool and console client only', () => {
    const template = synthesize();
    const pool = Object.keys(template.findResources('AWS::Cognito::UserPool'))[0]!;
    const client = Object.keys(template.findResources('AWS::Cognito::UserPoolClient'))[0]!;
    template.resourceCountIs('AWS::ApiGatewayV2::Authorizer', 1);
    template.hasResourceProperties('AWS::ApiGatewayV2::Authorizer', {
      AuthorizerType: 'JWT',
      IdentitySource: ['$request.header.Authorization'],
      JwtConfiguration: {
        Audience: [{ Ref: client }],
        Issuer: {
          'Fn::Join': ['', Match.arrayWith([Match.stringLikeRegexp('cognito-idp'), { Ref: pool }])],
        },
      },
    });
  });

  it('puts every route behind the authorizer', () => {
    const template = synthesize();
    const routes = Object.values(template.findResources('AWS::ApiGatewayV2::Route')).map(
      (route) => (route as { Properties: Record<string, unknown> }).Properties,
    );
    expect(routes.map((route) => route.RouteKey)).toEqual(['GET /owner/me']);
    for (const route of routes) expect(route.AuthorizationType).toBe('JWT');
  });

  it('allows only the owner console origin and a low request rate', () => {
    const template = synthesize();
    template.hasResourceProperties('AWS::ApiGatewayV2::Api', {
      CorsConfiguration: Match.objectLike({ AllowOrigins: ['http://localhost:5174'] }),
    });
    template.hasResourceProperties('AWS::ApiGatewayV2::Stage', {
      DefaultRouteSettings: { ThrottlingRateLimit: 20, ThrottlingBurstLimit: 40 },
    });
    synthesize({
      ...DEV,
      env: 'prod',
      dashboardUrl: 'https://fleet.example.com',
      ownerConsoleUrl: 'https://owner.example.com',
    }).hasResourceProperties('AWS::ApiGatewayV2::Api', {
      CorsConfiguration: Match.objectLike({ AllowOrigins: ['https://owner.example.com'] }),
    });
    synthesize({ ...DEV, ownerConsoleUrl: 'https://owner-dev.example.com' }).hasResourceProperties(
      'AWS::ApiGatewayV2::Api',
      {
        CorsConfiguration: Match.objectLike({
          AllowOrigins: ['https://owner-dev.example.com', 'http://localhost:5174'],
        }),
      },
    );
  });

  it('runs the owner handler on Node 24 ARM with the Core table and customer pool', () => {
    const template = synthesize();
    template.hasResourceProperties('AWS::Lambda::Function', {
      Runtime: 'nodejs24.x',
      Architectures: ['arm64'],
      MemorySize: 256,
      Timeout: 15,
      Environment: {
        Variables: Match.objectLike({
          CORE_TABLE: Match.anyValue(),
          CUSTOMER_USER_POOL_ID: Match.anyValue(),
        }),
      },
    });
    template.hasResourceProperties('AWS::Logs::LogGroup', { RetentionInDays: Match.anyValue() });
  });

  it('grants only Core-table data access and three customer-pool admin calls', () => {
    const all = statements(synthesize());
    const cognito = all.filter((statement) =>
      actionsOf(statement).some((action) => action.startsWith('cognito-idp:')),
    );
    expect(cognito).toHaveLength(1);
    expect(actionsOf(cognito[0]!).sort()).toEqual([
      'cognito-idp:AdminCreateUser',
      'cognito-idp:AdminDisableUser',
      'cognito-idp:AdminEnableUser',
    ]);
    // The customer pool, imported from the Identity stack; never a wildcard.
    expect(JSON.stringify(cognito[0]!.Resource)).toMatch(/Identity/);
    expect(cognito[0]!.Resource).not.toBe('*');

    const others = all.filter((statement) => !cognito.includes(statement));
    for (const statement of others) {
      for (const action of actionsOf(statement)) expect(action).toMatch(/^dynamodb:/);
      expect(JSON.stringify(statement.Resource)).toMatch(/Data/);
    }
    expect(others.length).toBeGreaterThan(0);
  });

  it('publishes the pool, client and API address', () => {
    const outputs = synthesize().findOutputs('*');
    expect(Object.keys(outputs)).toEqual(
      expect.arrayContaining(['OwnerUserPoolId', 'OwnerUserPoolClientId', 'OwnerApiUrl']),
    );
  });
});
