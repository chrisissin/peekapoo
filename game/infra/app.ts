/**
 * One stack per AWS account (or per stage in an account):
 *   CloudFront  ->  S3 (the page)            for /
 *               ->  API Gateway -> Lambda    for /api/*
 *   Lambda      ->  DynamoDB (games), S3 (photos), Bedrock (the judge), SNS (SMS reminders)
 *   EventBridge ->  Lambda every 5 minutes (opens and closes daily games, sends reminders)
 *
 *   npm run deploy -w @peekapoo/aws -- --profile my-aws
 *   npm run deploy -w @peekapoo/aws -- --profile my-aws -c stage=test -c judgeModel=<bedrock model id>
 */
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { App, CfnOutput, Duration, RemovalPolicy, Stack } from "aws-cdk-lib";
import type { StackProps } from "aws-cdk-lib";
import { AttributeType, BillingMode, Table } from "aws-cdk-lib/aws-dynamodb";
import { BlockPublicAccess, Bucket, BucketEncryption } from "aws-cdk-lib/aws-s3";
import { BucketDeployment, Source } from "aws-cdk-lib/aws-s3-deployment";
import { Runtime } from "aws-cdk-lib/aws-lambda";
import { NodejsFunction } from "aws-cdk-lib/aws-lambda-nodejs";
import { PolicyStatement } from "aws-cdk-lib/aws-iam";
import { Rule, Schedule } from "aws-cdk-lib/aws-events";
import { LambdaFunction } from "aws-cdk-lib/aws-events-targets";
import { HttpApi, HttpMethod } from "aws-cdk-lib/aws-apigatewayv2";
import { HttpLambdaIntegration } from "aws-cdk-lib/aws-apigatewayv2-integrations";
import { AllowedMethods, CachePolicy, Distribution, OriginRequestPolicy, ViewerProtocolPolicy } from "aws-cdk-lib/aws-cloudfront";
import { HttpOrigin, S3BucketOrigin } from "aws-cdk-lib/aws-cloudfront-origins";
import type { Construct } from "constructs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");

class PeekapooStack extends Stack {
  constructor(scope: Construct, id: string, props: StackProps & { judgeModel: string }) {
    super(scope, id, props);

    // Prototype settings: everything is deleted with the stack. Change to RETAIN before real players depend on it.
    const table = new Table(this, "Games", {
      partitionKey: { name: "pk", type: AttributeType.STRING },
      sortKey: { name: "sk", type: AttributeType.STRING },
      billingMode: BillingMode.PAY_PER_REQUEST,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    const photos = new Bucket(this, "Photos", {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      encryption: BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      lifecycleRules: [{ expiration: Duration.days(90) }],
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });
    const site = new Bucket(this, "Site", {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      encryption: BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    const fn = new NodejsFunction(this, "Api", {
      entry: join(root, "src", "lambda.ts"),
      handler: "handler",
      runtime: Runtime.NODEJS_24_X,
      memorySize: 512,
      timeout: Duration.seconds(30),
      environment: { TABLE_NAME: table.tableName, PHOTO_BUCKET: photos.bucketName, JUDGE_MODEL_ID: props.judgeModel },
      bundling: { minify: true, sourceMap: true, target: "node24" },
    });
    table.grantReadWriteData(fn);
    photos.grantReadWrite(fn);
    // SMS reminders through SNS. A new account starts in the SNS SMS sandbox: verify each number there first.
    fn.addToRolePolicy(new PolicyStatement({
      actions: ["sns:Publish", "sns:GetSMSSandboxAccountStatus", "sns:ListSMSSandboxPhoneNumbers", "sns:CreateSMSSandboxPhoneNumber", "sns:DeleteSMSSandboxPhoneNumber", "sns:VerifySMSSandboxPhoneNumber"],
      resources: ["*"],
    }));
    // Opens and closes daily games.
    new Rule(this, "DailyTick", { schedule: Schedule.rate(Duration.minutes(5)), targets: [new LambdaFunction(fn)] });
    if (props.judgeModel) {
      fn.addToRolePolicy(new PolicyStatement({ actions: ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"], resources: ["*"] }));
    }

    const api = new HttpApi(this, "Http");
    api.addRoutes({ path: "/api/{proxy+}", methods: [HttpMethod.GET, HttpMethod.POST], integration: new HttpLambdaIntegration("ApiIntegration", fn) });
    // Keep a public prototype cheap and hard to flood.
    const stage = api.defaultStage?.node.defaultChild as { throttle?: unknown; addPropertyOverride?: (k: string, v: unknown) => void } | undefined;
    stage?.addPropertyOverride?.("DefaultRouteSettings", { ThrottlingRateLimit: 20, ThrottlingBurstLimit: 40 });

    const dist = new Distribution(this, "Cdn", {
      defaultRootObject: "index.html",
      defaultBehavior: { origin: S3BucketOrigin.withOriginAccessControl(site), viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS },
      additionalBehaviors: {
        "/api/*": {
          origin: new HttpOrigin(`${api.apiId}.execute-api.${this.region}.amazonaws.com`),
          viewerProtocolPolicy: ViewerProtocolPolicy.HTTPS_ONLY,
          allowedMethods: AllowedMethods.ALLOW_ALL,
          cachePolicy: CachePolicy.CACHING_DISABLED,
          originRequestPolicy: OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
        },
      },
      errorResponses: [{ httpStatus: 403, responseHttpStatus: 200, responsePagePath: "/index.html" }],
    });

    new BucketDeployment(this, "DeploySite", { sources: [Source.asset(join(root, "web"))], destinationBucket: site, distribution: dist, distributionPaths: ["/*"] });

    new CfnOutput(this, "Url", { value: `https://${dist.distributionDomainName}` });
    new CfnOutput(this, "Judge", { value: props.judgeModel || "mock (set -c judgeModel=<bedrock model id>)" });
  }
}

const app = new App();
const stage = String(app.node.tryGetContext("stage") ?? "dev");
const judgeModel = String(app.node.tryGetContext("judgeModel") ?? process.env["JUDGE_MODEL_ID"] ?? "");
new PeekapooStack(app, `Peekapoo-${stage}`, {
  env: { account: process.env["CDK_DEFAULT_ACCOUNT"], region: process.env["CDK_DEFAULT_REGION"] },
  judgeModel,
});
