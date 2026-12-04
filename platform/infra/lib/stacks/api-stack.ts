import { CfnOutput, Duration, Fn, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import {
  AllowedMethods,
  CacheCookieBehavior,
  CacheHeaderBehavior,
  CachePolicy,
  CacheQueryStringBehavior,
  Distribution,
  OriginProtocolPolicy,
  OriginRequestCookieBehavior,
  OriginRequestHeaderBehavior,
  OriginRequestPolicy,
  OriginRequestQueryStringBehavior,
  PriceClass,
  ViewerProtocolPolicy,
} from 'aws-cdk-lib/aws-cloudfront';
import { HttpOrigin } from 'aws-cdk-lib/aws-cloudfront-origins';
import { CorsHttpMethod, HttpApi, HttpMethod, type CfnStage } from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpJwtAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import { Architecture, Runtime } from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import { BlockPublicAccess, Bucket, BucketEncryption, HttpMethods } from 'aws-cdk-lib/aws-s3';
import { Topic, type ITopic } from 'aws-cdk-lib/aws-sns';
import { EmailSubscription } from 'aws-cdk-lib/aws-sns-subscriptions';
import type { IQueue } from 'aws-cdk-lib/aws-sqs';
import type { Construct } from 'constructs';
import type { EnvConfig } from '../config';
import { alarmOnErrors, alarmOnServerErrors } from '../constructs/alarms';
import { allowGeocoding } from '../constructs/geocoding';
import type { DataStack } from './data-stack';
import type { IdentityStack } from './identity-stack';

export interface ApiStackProps extends StackProps {
  config: EnvConfig;
  data: DataStack;
  identity: IdentityStack;
  platformPath: string;
  dashboardUrl?: string;
  additionalBrowserOrigins?: string[];
  ingestQueue: IQueue;
  /** New announcements are published here for the notification service to deliver. */
  announcementsTopic?: ITopic;
  /** Operational alarms email this topic; without it no alarms are created. */
  alarmTopic?: ITopic;
  /** Prod: the us-east-1 web ACL (StudentWafStack) for the student CloudFront distribution. */
  studentWebAclArn?: string;
}

export class ApiStack extends Stack {
  readonly api: HttpApi;

  constructor(scope: Construct, id: string, props: ApiStackProps) {
    super(scope, id, props);
    const dashboardUrl = props.dashboardUrl ?? props.config.dashboardUrl;
    const browserOrigins =
      props.config.envName === 'dev'
        ? [
            ...new Set([
              dashboardUrl,
              'http://localhost:5173',
              ...(props.additionalBrowserOrigins ?? []),
              ...props.config.extraOrigins,
            ]),
          ]
        : [
            ...new Set([
              dashboardUrl,
              ...(props.additionalBrowserOrigins ?? []),
              ...props.config.extraOrigins,
            ]),
          ];
    // Issue and fuel-receipt photos from driver phones. Private; reached only via presigned URLs.
    const photos = new Bucket(this, 'DriverPhotos', {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      encryption: BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      lifecycleRules: [
        { expiration: Duration.days(365) },
        { abortIncompleteMultipartUploadAfter: Duration.days(1) },
      ],
      // Photos are evidence (accidents, receipts); never delete them with the stack.
      removalPolicy: RemovalPolicy.RETAIN,
    });
    // The Android driver app, uploaded by `npm run release:android`. Private: drivers download it
    // only through expiring links made in the dashboard. Versions are kept to roll back a bad one.
    const driverApp = new Bucket(this, 'DriverApp', {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      encryption: BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      versioned: true,
      lifecycleRules: [{ noncurrentVersionExpiration: Duration.days(90) }],
      removalPolicy: RemovalPolicy.RETAIN,
    });
    // Vehicle documents and service invoices (module `documents`). Private: browsers upload into
    // pending/ through 10-minute presigned links; the API checks size and type, then moves the file
    // under tenants/<tenant>/vehicles/<vehicle>/. Unconfirmed uploads are deleted after a day.
    const vehicleFiles = new Bucket(this, 'VehicleFiles', {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      encryption: BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      cors: [
        {
          allowedMethods: [HttpMethods.PUT],
          allowedOrigins: browserOrigins,
          allowedHeaders: ['content-type'],
          maxAge: 3600,
        },
      ],
      lifecycleRules: [
        { prefix: 'pending/', expiration: Duration.days(1) },
        { abortIncompleteMultipartUploadAfter: Duration.days(1) },
      ],
      // Documents are legal records; never delete them with the stack.
      removalPolicy: RemovalPolicy.RETAIN,
    });
    new CfnOutput(this, 'DriverAppBucket', {
      value: driverApp.bucketName,
      description: 'Where the release script uploads the Android driver app',
    });
    // SOS and serious issue reports are emailed here. AWS sends a confirmation email first;
    // nothing arrives until that link is clicked.
    const driverAlerts = new Topic(this, 'DriverAlerts', { displayName: 'Trackify driver alerts' });
    driverAlerts.addSubscription(new EmailSubscription(props.config.alertEmail));

    const handler = new NodejsFunction(this, 'FleetApiHandler', {
      entry: `${props.platformPath}/services/api/src/handler.ts`,
      runtime: Runtime.NODEJS_24_X,
      architecture: Architecture.ARM_64,
      memorySize: 256,
      timeout: Duration.seconds(15),
      environment: {
        CORE_TABLE: props.data.core.tableName,
        DEVICE_STATE_TABLE: props.data.deviceState.tableName,
        POSITIONS_TABLE: props.data.positions.tableName,
        EVENTS_TABLE: props.data.events.tableName,
        TRIPS_TABLE: props.data.trips.tableName,
        DAILY_STATS_TABLE: props.data.dailyStats.tableName,
        COMMANDS_TABLE: props.data.commands.tableName,
        ONBOARDING_TABLE: props.data.onboarding.tableName,
        ONBOARDING_WEB_URL: dashboardUrl,
        PHOTOS_BUCKET: photos.bucketName,
        DRIVER_APP_BUCKET: driverApp.bucketName,
        VEHICLE_FILES_BUCKET: vehicleFiles.bucketName,
        USER_POOL_ID: props.identity.userPool.userPoolId,
        ...(props.announcementsTopic
          ? { ANNOUNCEMENTS_TOPIC_ARN: props.announcementsTopic.topicArn }
          : {}),
      },
      logGroup: new LogGroup(this, 'FleetApiLogs', { retention: RetentionDays.ONE_WEEK }),
      bundling: { minify: true, sourceMap: true },
    });
    props.data.core.grantReadWriteData(handler);
    props.data.deviceState.grantReadData(handler);
    props.data.positions.grantReadData(handler);
    props.data.events.grantReadData(handler);
    props.data.trips.grantReadData(handler);
    props.data.dailyStats.grantReadData(handler);
    props.data.commands.grantReadWriteData(handler);
    props.data.onboarding.grantReadWriteData(handler);
    photos.grantRead(handler);
    driverApp.grantRead(handler);
    vehicleFiles.grantReadWrite(handler);
    vehicleFiles.grantDelete(handler);
    allowGeocoding(handler, props.config);
    props.announcementsTopic?.grantPublish(handler);
    props.identity.userPool.grant(
      handler,
      'cognito-idp:AdminCreateUser',
      'cognito-idp:AdminDeleteUser',
      'cognito-idp:AdminDisableUser',
      'cognito-idp:AdminEnableUser',
    );
    const authorizer = new HttpJwtAuthorizer(
      'CognitoAuthorizer',
      `https://cognito-idp.${this.region}.amazonaws.com/${props.identity.userPool.userPoolId}`,
      { jwtAudience: [props.identity.client.userPoolClientId] },
    );
    this.api = new HttpApi(this, 'FleetApi', {
      corsPreflight: {
        allowOrigins: browserOrigins,
        // x-student-token: the student page's sign-in token (module `studentAccess`).
        allowHeaders: ['authorization', 'content-type', 'x-student-token'],
        allowMethods: [
          CorsHttpMethod.GET,
          CorsHttpMethod.POST,
          CorsHttpMethod.PATCH,
          CorsHttpMethod.PUT,
          CorsHttpMethod.DELETE,
          CorsHttpMethod.OPTIONS,
        ],
      },
    });
    // One invoke permission for the whole API instead of one per route: with 80+ routes the
    // per-route statements exceed Lambda's 20 KB resource-policy limit. The handler still checks
    // the caller's login and role on every request.
    const integration = new HttpLambdaIntegration('FleetApiIntegration', handler, {
      scopePermissionToRoute: false,
    });
    this.api.addRoutes({
      path: '/me/push-tokens',
      methods: [HttpMethod.GET, HttpMethod.POST],
      integration,
      authorizer,
    });
    this.api.addRoutes({
      path: '/me/push-tokens/{tokenId}',
      methods: [HttpMethod.DELETE],
      integration,
      authorizer,
    });
    this.api.addRoutes({
      path: '/me',
      methods: [HttpMethod.GET, HttpMethod.PATCH],
      integration,
      authorizer,
    });
    this.api.addRoutes({
      path: '/devices/{deviceId}/invitations',
      methods: [HttpMethod.GET, HttpMethod.POST],
      integration,
      authorizer,
    });
    this.api.addRoutes({
      path: '/invitations/{invitationId}',
      methods: [HttpMethod.DELETE],
      integration,
      authorizer,
    });
    for (const path of [
      '/devices/{deviceId}/events',
      '/devices/{deviceId}/trips',
      '/devices/{deviceId}/summary',
      '/devices/{deviceId}/stops',
      '/devices/{deviceId}/geofence-visits',
      '/devices/{deviceId}/chart',
      '/events',
      '/reports/{kind}',
      '/audit',
      '/statistics',
      '/geocode',
    ]) {
      this.api.addRoutes({ path, methods: [HttpMethod.GET], integration, authorizer });
    }
    this.api.addRoutes({
      path: '/announcements',
      methods: [HttpMethod.GET, HttpMethod.POST],
      integration,
      authorizer,
    });
    this.api.addRoutes({
      path: '/devices/{deviceId}/shares',
      methods: [HttpMethod.GET, HttpMethod.POST],
      integration,
      authorizer,
    });
    this.api.addRoutes({
      path: '/devices/{deviceId}/shares/{shareId}',
      methods: [HttpMethod.DELETE],
      integration,
      authorizer,
    });
    // Public share links: no sign-in, read-only, and only the linked vehicle's live position.
    const shared = new NodejsFunction(this, 'SharedLocationHandler', {
      entry: `${props.platformPath}/services/api/src/shared.ts`,
      runtime: Runtime.NODEJS_24_X,
      architecture: Architecture.ARM_64,
      memorySize: 256,
      timeout: Duration.seconds(10),
      environment: {
        CORE_TABLE: props.data.core.tableName,
        DEVICE_STATE_TABLE: props.data.deviceState.tableName,
      },
      logGroup: new LogGroup(this, 'SharedLocationLogs', { retention: RetentionDays.ONE_WEEK }),
      bundling: { minify: true, sourceMap: true },
    });
    props.data.core.grantReadData(shared);
    props.data.deviceState.grantReadData(shared);
    this.api.addRoutes({
      path: '/shared/{token}',
      methods: [HttpMethod.GET],
      integration: new HttpLambdaIntegration('SharedLocationIntegration', shared),
    });
    this.api.addRoutes({
      path: '/driver-app',
      methods: [HttpMethod.GET],
      integration,
      authorizer,
    });
    this.api.addRoutes({
      path: '/driver-app/links',
      methods: [HttpMethod.POST],
      integration,
      authorizer,
    });
    // The public end of a shared driver-app link: no sign-in, so it gets its own small function.
    const appDownload = new NodejsFunction(this, 'DriverAppDownloadHandler', {
      entry: `${props.platformPath}/services/api/src/driver-app-download.ts`,
      runtime: Runtime.NODEJS_24_X,
      architecture: Architecture.ARM_64,
      memorySize: 256,
      timeout: Duration.seconds(10),
      environment: {
        CORE_TABLE: props.data.core.tableName,
        DRIVER_APP_BUCKET: driverApp.bucketName,
      },
      logGroup: new LogGroup(this, 'DriverAppDownloadLogs', {
        retention: RetentionDays.ONE_WEEK,
      }),
      bundling: { minify: true, sourceMap: true },
    });
    props.data.core.grantReadData(appDownload);
    driverApp.grantRead(appDownload);
    const [downloadRoute] = this.api.addRoutes({
      path: '/driver-app/{token}',
      methods: [HttpMethod.GET],
      integration: new HttpLambdaIntegration('DriverAppDownloadIntegration', appDownload),
    });
    // A slow ceiling on the public download route, so a shared link cannot be hammered. The stage
    // must wait for the route: route settings for a route that does not exist yet are rejected.
    const stage = this.api.defaultStage?.node.defaultChild as CfnStage | undefined;
    // Every other route gets its own ceiling (per route, not shared), so a runaway client or
    // script cannot run up Lambda and DynamoDB costs. 1,000/s covers 10,000 phones reporting
    // every 10 s on /phone/positions, the load-test target in PLAN.md.
    stage?.addPropertyOverride('DefaultRouteSettings', {
      ThrottlingRateLimit: 1000,
      ThrottlingBurstLimit: 2000,
    });
    stage?.addPropertyOverride('RouteSettings', {
      'GET /driver-app/{token}': { ThrottlingRateLimit: 2, ThrottlingBurstLimit: 5 },
      // The public student page has its own, lower ceiling: a flood there cannot use up the
      // capacity that tracking, the driver app and the dashboard share.
      'GET /p/{proxy+}': { ThrottlingRateLimit: 50, ThrottlingBurstLimit: 100 },
      'POST /p/{proxy+}': { ThrottlingRateLimit: 20, ThrottlingBurstLimit: 40 },
    });
    if (stage && downloadRoute) stage.node.addDependency(downloadRoute);
    this.api.addRoutes({
      path: '/computed-attributes/test',
      methods: [HttpMethod.POST],
      integration,
      authorizer,
    });
    this.api.addRoutes({
      path: '/devices/{deviceId}/accumulators',
      methods: [HttpMethod.POST],
      integration,
      authorizer,
    });
    this.api.addRoutes({
      path: '/devices/{deviceId}/commands',
      methods: [HttpMethod.POST],
      integration,
      authorizer,
    });

    const onboarding = new NodejsFunction(this, 'OnboardingHandler', {
      entry: `${props.platformPath}/services/onboarding-api/src/handler.ts`,
      runtime: Runtime.NODEJS_24_X,
      architecture: Architecture.ARM_64,
      memorySize: 256,
      timeout: Duration.seconds(10),
      environment: {
        ONBOARDING_TABLE: props.data.onboarding.tableName,
        API_BASE_URL: this.api.apiEndpoint,
      },
      logGroup: new LogGroup(this, 'OnboardingLogs', { retention: RetentionDays.ONE_WEEK }),
      bundling: { minify: true, sourceMap: true },
    });
    props.data.onboarding.grantReadWriteData(onboarding);
    this.api.addRoutes({
      path: '/onboard/{code}/redeem',
      methods: [HttpMethod.POST],
      integration: new HttpLambdaIntegration('OnboardingIntegration', onboarding),
    });

    const phoneIngest = new NodejsFunction(this, 'PhoneIngestHandler', {
      entry: `${props.platformPath}/services/ingest-http/src/handler.ts`,
      runtime: Runtime.NODEJS_24_X,
      architecture: Architecture.ARM_64,
      memorySize: 256,
      timeout: Duration.seconds(15),
      environment: {
        ONBOARDING_TABLE: props.data.onboarding.tableName,
        INGEST_QUEUE_URL: props.ingestQueue.queueUrl,
        DEVICE_STATE_TABLE: props.data.deviceState.tableName,
      },
      logGroup: new LogGroup(this, 'PhoneIngestLogs', { retention: RetentionDays.ONE_WEEK }),
      bundling: { minify: true, sourceMap: true },
    });
    props.data.onboarding.grantReadData(phoneIngest);
    props.ingestQueue.grantSendMessages(phoneIngest);
    // Check-ins without a position only refresh "last seen".
    props.data.deviceState.grant(phoneIngest, 'dynamodb:UpdateItem');
    this.api.addRoutes({
      path: '/phone/positions',
      methods: [HttpMethod.POST],
      integration: new HttpLambdaIntegration('PhoneIngestIntegration', phoneIngest),
    });
    this.api.addRoutes({
      path: '/devices',
      methods: [HttpMethod.GET, HttpMethod.POST],
      integration,
      authorizer,
    });
    this.api.addRoutes({
      path: '/devices/{deviceId}',
      methods: [HttpMethod.PATCH, HttpMethod.DELETE],
      integration,
      authorizer,
    });
    this.api.addRoutes({
      path: '/devices/{deviceId}/positions',
      methods: [HttpMethod.GET],
      integration,
      authorizer,
    });
    this.api.addRoutes({
      path: '/drivers',
      methods: [HttpMethod.GET, HttpMethod.POST],
      integration,
      authorizer,
    });
    this.api.addRoutes({
      path: '/drivers/{driverId}',
      methods: [HttpMethod.PATCH, HttpMethod.DELETE],
      integration,
      authorizer,
    });
    for (const path of ['/organisation']) {
      this.api.addRoutes({
        path,
        methods: [HttpMethod.GET, HttpMethod.PATCH],
        integration,
        authorizer,
      });
    }
    for (const resource of [
      'groups',
      'geofences',
      'alert-rules',
      'calendars',
      'scheduled-reports',
      'computed-attributes',
      'maintenances',
    ]) {
      this.api.addRoutes({
        path: `/${resource}`,
        methods: [HttpMethod.GET, HttpMethod.POST],
        integration,
        authorizer,
      });
      this.api.addRoutes({
        path: `/${resource}/{id}`,
        methods: [HttpMethod.PATCH, HttpMethod.DELETE],
        integration,
        authorizer,
      });
    }
    this.api.addRoutes({
      path: '/users',
      methods: [HttpMethod.GET, HttpMethod.POST],
      integration,
      authorizer,
    });
    this.api.addRoutes({
      path: '/users/{userId}',
      methods: [HttpMethod.PATCH, HttpMethod.DELETE],
      integration,
      authorizer,
    });
    this.api.addRoutes({ path: '/alerts', methods: [HttpMethod.GET], integration, authorizer });
    this.api.addRoutes({ path: '/trips', methods: [HttpMethod.GET], integration, authorizer });
    this.api.addRoutes({
      path: '/trips/{deviceId}/{startTime}/{tripId}/review',
      methods: [HttpMethod.POST],
      integration,
      authorizer,
    });
    // Documents, service and renewal reminders (module `documents`; the handler checks it).
    const documentRoutes: Array<[string, HttpMethod[]]> = [
      ['/documents', [HttpMethod.GET]],
      ['/settings/reminders', [HttpMethod.GET, HttpMethod.PUT]],
      ['/devices/{deviceId}/documents', [HttpMethod.GET, HttpMethod.POST]],
      ['/devices/{deviceId}/documents/upload-url', [HttpMethod.POST]],
      ['/devices/{deviceId}/documents/{type}', [HttpMethod.DELETE]],
      ['/devices/{deviceId}/documents/{type}/history', [HttpMethod.GET]],
      ['/devices/{deviceId}/files', [HttpMethod.GET]],
      ['/devices/{deviceId}/services', [HttpMethod.GET, HttpMethod.POST]],
      ['/devices/{deviceId}/service-plan', [HttpMethod.PUT]],
      // Odometer duty trips (module `odometer`).
      ['/odometer-trips', [HttpMethod.GET]],
      ['/odometer-trips/{deviceId}/{startTime}/{clientId}/photos', [HttpMethod.GET]],
      ['/odometer-trips/{deviceId}/{startTime}/{clientId}/billing', [HttpMethod.POST]],
      ['/odometer-trips/{deviceId}/{startTime}/{clientId}/correct', [HttpMethod.POST]],
      ['/devices/{deviceId}/odometer-reset', [HttpMethod.POST]],
      // College transport (modules `collegeTransport`, `studentAccess`).
      ['/college', [HttpMethod.GET, HttpMethod.PUT]],
      ['/bus-routes', [HttpMethod.GET, HttpMethod.POST]],
      ['/bus-routes/{routeId}', [HttpMethod.GET, HttpMethod.PUT, HttpMethod.DELETE]],
      ['/bus-routes/{routeId}/evening-from-morning', [HttpMethod.POST]],
      ['/students', [HttpMethod.GET, HttpMethod.POST]],
      ['/students/export', [HttpMethod.GET]],
      ['/students/import', [HttpMethod.POST]],
      ['/students/{studentId}', [HttpMethod.PATCH, HttpMethod.DELETE]],
      ['/students/{studentId}/pin', [HttpMethod.POST]],
      ['/runs', [HttpMethod.GET]],
      ['/runs/{runId}', [HttpMethod.GET]],
      ['/runs/{runId}/{action}', [HttpMethod.POST]],
      ['/devices/{deviceId}/bus-qr', [HttpMethod.GET]],
      ['/devices/{deviceId}/bus-qr/rotate', [HttpMethod.POST]],
    ];
    for (const [path, methods] of documentRoutes)
      this.api.addRoutes({ path, methods, integration, authorizer });
    this.api.addRoutes({
      path: '/alerts/{alertId}',
      methods: [HttpMethod.PATCH],
      integration,
      authorizer,
    });
    this.api.addRoutes({
      path: '/devices/{deviceId}/activity',
      methods: [HttpMethod.GET],
      integration,
      authorizer,
    });
    this.api.addRoutes({
      path: '/devices/{deviceId}/messages',
      methods: [HttpMethod.POST],
      integration,
      authorizer,
    });

    // The driver app. No Cognito: each request carries the phone's own device credential.
    const phoneApi = new NodejsFunction(this, 'PhoneApiHandler', {
      entry: `${props.platformPath}/services/api/src/phone.ts`,
      runtime: Runtime.NODEJS_24_X,
      architecture: Architecture.ARM_64,
      memorySize: 256,
      timeout: Duration.seconds(15),
      environment: {
        CORE_TABLE: props.data.core.tableName,
        ONBOARDING_TABLE: props.data.onboarding.tableName,
        DEVICE_STATE_TABLE: props.data.deviceState.tableName,
        POSITIONS_TABLE: props.data.positions.tableName,
        EVENTS_TABLE: props.data.events.tableName,
        TRIPS_TABLE: props.data.trips.tableName,
        DAILY_STATS_TABLE: props.data.dailyStats.tableName,
        COMMANDS_TABLE: props.data.commands.tableName,
        PHOTOS_BUCKET: photos.bucketName,
        ALERTS_TOPIC_ARN: driverAlerts.topicArn,
        DASHBOARD_URL: dashboardUrl,
      },
      logGroup: new LogGroup(this, 'PhoneApiLogs', { retention: RetentionDays.ONE_WEEK }),
      bundling: { minify: true, sourceMap: true },
    });
    props.data.core.grantReadWriteData(phoneApi);
    props.data.onboarding.grantReadData(phoneApi);
    props.data.trips.grantReadData(phoneApi);
    // Odometer duty trips measure tracked km from stored positions.
    props.data.positions.grantReadData(phoneApi);
    photos.grantPut(phoneApi);
    driverAlerts.grantPublish(phoneApi);
    const phoneIntegration = new HttpLambdaIntegration('PhoneApiIntegration', phoneApi);
    for (const [path, method] of [
      ['/phone/config', HttpMethod.GET],
      ['/phone/activity', HttpMethod.POST],
      ['/phone/messages', HttpMethod.GET],
      ['/phone/photos', HttpMethod.POST],
      ['/phone/today', HttpMethod.GET],
      ['/phone/odometer', HttpMethod.POST],
      ['/phone/odometer/{clientId}', HttpMethod.PATCH],
      ['/phone/runs/{runId}/start', HttpMethod.POST],
      ['/phone/runs/{runId}/end', HttpMethod.POST],
    ] as const) {
      this.api.addRoutes({ path, methods: [method], integration: phoneIntegration });
    }
    if (props.alarmTopic) {
      alarmOnErrors(this, handler, props.alarmTopic);
      alarmOnErrors(this, phoneIngest, props.alarmTopic);
      alarmOnServerErrors(
        this,
        'FleetApiServerErrors',
        this.api.metricServerError({ period: Duration.minutes(5), statistic: 'Sum' }),
        props.alarmTopic,
      );
    }
    new CfnOutput(this, 'ApiUrl', { value: this.api.apiEndpoint });

    // The public student page (module `studentAccess`): its own Lambda, capped in prod so a flood
    // only slows the student page, never tracking. Students reach it through CloudFront, which
    // caches the live bus view for 5 seconds: every student on a bus shares one copy.
    const studentApi = new NodejsFunction(this, 'StudentApiHandler', {
      entry: `${props.platformPath}/services/api/src/student-api.ts`,
      runtime: Runtime.NODEJS_24_X,
      architecture: Architecture.ARM_64,
      memorySize: 256,
      timeout: Duration.seconds(10),
      // Needs the account's concurrency limit raised from the new-account default first.
      ...(props.config.envName === 'prod' && { reservedConcurrentExecutions: 20 }),
      environment: {
        CORE_TABLE: props.data.core.tableName,
        DEVICE_STATE_TABLE: props.data.deviceState.tableName,
      },
      logGroup: new LogGroup(this, 'StudentApiLogs', { retention: RetentionDays.ONE_WEEK }),
      bundling: { minify: true, sourceMap: true },
    });
    props.data.core.grantReadWriteData(studentApi);
    props.data.deviceState.grantReadData(studentApi);
    const studentRoutes = this.api.addRoutes({
      path: '/p/{proxy+}',
      methods: [HttpMethod.GET, HttpMethod.POST],
      integration: new HttpLambdaIntegration('StudentApiIntegration', studentApi),
    });
    // The stage's RouteSettings name these routes: they must exist before the stage is updated.
    for (const route of studentRoutes) stage?.node.addDependency(route);
    const apiDomain = Fn.select(2, Fn.split('/', this.api.apiEndpoint));
    const studentOrigin = new HttpOrigin(apiDomain, {
      protocolPolicy: OriginProtocolPolicy.HTTPS_ONLY,
    });
    const forwardStudent = new OriginRequestPolicy(this, 'StudentForward', {
      // Origin and the preflight headers let API Gateway answer CORS for the student page.
      headerBehavior: OriginRequestHeaderBehavior.allowList(
        'x-student-token',
        'content-type',
        'cloudfront-viewer-address',
        'origin',
        'access-control-request-method',
        'access-control-request-headers',
      ),
      queryStringBehavior: OriginRequestQueryStringBehavior.none(),
      cookieBehavior: OriginRequestCookieBehavior.none(),
    });
    const liveCache = new CachePolicy(this, 'StudentLiveCache', {
      comment: 'Live bus view: one copy per run for 5 seconds',
      minTtl: Duration.seconds(0),
      defaultTtl: Duration.seconds(5),
      maxTtl: Duration.seconds(30),
      // One copy per site: the CORS answer names the site that asked, so sites must not share.
      headerBehavior: CacheHeaderBehavior.allowList('origin'),
      queryStringBehavior: CacheQueryStringBehavior.none(),
      cookieBehavior: CacheCookieBehavior.none(),
      enableAcceptEncodingGzip: true,
    });
    const studentCdn = new Distribution(this, 'StudentCdn', {
      comment: 'Trackify student page API',
      defaultBehavior: {
        origin: studentOrigin,
        allowedMethods: AllowedMethods.ALLOW_ALL,
        viewerProtocolPolicy: ViewerProtocolPolicy.HTTPS_ONLY,
        cachePolicy: CachePolicy.CACHING_DISABLED,
        originRequestPolicy: forwardStudent,
      },
      additionalBehaviors: {
        '/p/live/*': {
          origin: studentOrigin,
          allowedMethods: AllowedMethods.ALLOW_GET_HEAD,
          viewerProtocolPolicy: ViewerProtocolPolicy.HTTPS_ONLY,
          cachePolicy: liveCache,
        },
        '/p/bus/*': {
          origin: studentOrigin,
          allowedMethods: AllowedMethods.ALLOW_ALL,
          viewerProtocolPolicy: ViewerProtocolPolicy.HTTPS_ONLY,
          cachePolicy: CachePolicy.CACHING_DISABLED,
          originRequestPolicy: forwardStudent,
        },
      },
      priceClass: PriceClass.PRICE_CLASS_200,
      ...(props.studentWebAclArn && { webAclId: props.studentWebAclArn }),
    });
    new CfnOutput(this, 'StudentApiUrl', {
      value: `https://${studentCdn.distributionDomainName}`,
      description: 'Set as NEXT_PUBLIC_STUDENT_API_URL for the dashboard build (student page)',
    });
    if (props.alarmTopic) alarmOnErrors(this, studentApi, props.alarmTopic);
  }
}
