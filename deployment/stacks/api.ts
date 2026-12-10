import { Construct } from "constructs";
import {
  aws_apigateway as apigateway,
  aws_ec2 as ec2,
  aws_events as events,
  aws_events_targets as targets,
  aws_iam as iam,
  aws_logs as logs,
  aws_wafv2 as wafv2,
  CfnOutput,
  Duration,
  RemovalPolicy,
} from "aws-cdk-lib";
import { Lambda } from "../constructs/lambda.ts";
import { WafConstruct } from "../constructs/waf.ts";
import { LambdaDynamoEventSource } from "../constructs/lambda-dynamo-event.ts";
import { isLocalAws } from "../local/util.ts";
import { DynamoDBTable } from "../constructs/dynamodb-table.ts";

interface CreateApiGatewayProps {
  scope: Construct;
  stage: string;
  project: string;
  isDev: boolean;
}

export function createApiGateway(props: CreateApiGatewayProps) {
  const { scope, stage, project, isDev } = props;

  const service = "app-api";

  const logGroup = new logs.LogGroup(scope, "ApiAccessLogs", {
    removalPolicy: isDev ? RemovalPolicy.DESTROY : RemovalPolicy.RETAIN,
    retention: logs.RetentionDays.THREE_YEARS, // exceeds the 30 month requirement
  });

  const api = new apigateway.RestApi(scope, "ApiGatewayRestApi", {
    restApiName: `${stage}-app-api`,
    deploy: true,
    cloudWatchRole: false,
    deployOptions: {
      stageName: stage,
      tracingEnabled: true,
      loggingLevel: isDev
        ? apigateway.MethodLoggingLevel.OFF
        : apigateway.MethodLoggingLevel.INFO,
      dataTraceEnabled: true,
      metricsEnabled: false,
      throttlingBurstLimit: 5000,
      throttlingRateLimit: 10000,
      cachingEnabled: false,
      cacheTtl: Duration.seconds(300),
      cacheDataEncrypted: false,
      accessLogDestination: new apigateway.LogGroupLogDestination(logGroup),
      accessLogFormat: apigateway.AccessLogFormat.custom(
        "requestId: $context.requestId, ip: $context.identity.sourceIp, " +
          "caller: $context.identity.caller, user: $context.identity.user, " +
          "requestTime: $context.requestTime, httpMethod: $context.httpMethod, " +
          "resourcePath: $context.resourcePath, status: $context.status, " +
          "protocol: $context.protocol, responseLength: $context.responseLength"
      ),
    },
    defaultCorsPreflightOptions: {
      allowOrigins: apigateway.Cors.ALL_ORIGINS,
      allowMethods: apigateway.Cors.ALL_METHODS,
    },
  });

  // MiniStack does not support these gateway response types.
  if (!isLocalAws) {
    api.addGatewayResponse("Default4XXResponse", {
      type: apigateway.ResponseType.DEFAULT_4XX,
      responseHeaders: {
        "Access-Control-Allow-Origin": "'*'",
        "Access-Control-Allow-Headers": "'*'",
      },
    });

    api.addGatewayResponse("Default5XXResponse", {
      type: apigateway.ResponseType.DEFAULT_5XX,
      responseHeaders: {
        "Access-Control-Allow-Origin": "'*'",
        "Access-Control-Allow-Headers": "'*'",
      },
    });
  }

  if (!isLocalAws) {
    const waf = new WafConstruct(
      scope,
      "ApiWafConstruct",
      {
        name: `${project}-${stage}-${service}`,
        blockRequestBodyOver8KB: false,
      },
      "REGIONAL"
    );

    new wafv2.CfnWebACLAssociation(scope, "WebACLAssociation", {
      resourceArn: api.deploymentStage.stageArn,
      webAclArn: waf.webAcl.attrArn,
    });
  }

  const apiGatewayRestApiUrl = api.url.slice(0, -1);
  new CfnOutput(scope, "ApiUrl", { value: apiGatewayRestApiUrl });
  return { api, restApiId: api.restApiId, apiGatewayRestApiUrl };
}

export function createApiLambdas(
  props: CreateApiGatewayProps & {
    api: apigateway.RestApi;
    tables: DynamoDBTable[];
    brokerString: string;
    kafkaClientId?: string;
    kafkaAuthorizedSubnets: ec2.ISubnet[];
    vpc: ec2.IVpc;
    userPoolId: string;
    userPoolClientId: string;
  }
) {
  const {
    scope,
    stage,
    isDev,
    vpc,
    kafkaAuthorizedSubnets,
    tables,
    brokerString,
    kafkaClientId,
    api,
    userPoolId,
    userPoolClientId,
  } = props;
  const service = "app-api";
  const kafkaSecurityGroup = new ec2.SecurityGroup(
    scope,
    "KafkaSecurityGroup",
    {
      vpc,
      description:
        "Security Group for streaming functions. Egress all is set by default.",
      allowAllOutbound: true,
    }
  );

  const environment = {
    brokerString,
    KAFKA_CLIENT_ID: kafkaClientId ?? `${process.env.PROJECT}-${stage}`,
    STAGE: stage,
    COGNITO_USER_POOL_ID: userPoolId,
    COGNITO_USER_POOL_CLIENT_ID: userPoolClientId,
    ...(isLocalAws ? { COGNITO_LOCAL_ENDPOINT: "http://127.0.0.1:4566" } : {}),
    ...Object.fromEntries(
      tables.map((table) => [`${table.node.id}Table`, table.table.tableName])
    ),
  };

  const additionalPolicies = [
    new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: [
        "cognito-idp:AdminGetUser",
        "ses:SendEmail",
        "ses:SendRawEmail",
        "lambda:InvokeFunction",
      ],
      resources: ["*"],
    }),
  ];

  const commonProps = {
    brokerString,
    stackName: `${service}-${stage}`,
    api,
    environment,
    additionalPolicies,
    isDev,
    tables,
  };

  new Lambda(scope, "ForceKafkaSync", {
    entry: "services/app-api/handlers/kafka/forceKafkaSync.ts",
    handler: "main",
    timeout: Duration.minutes(15),
    memorySize: 3072,
    ...commonProps,
  });

  const dataConnectTables = tables.filter((table) =>
    [
      "FormQuestions",
      "AuthUser",
      "StateForms",
      "Forms",
      "FormTemplates",
      "FormAnswers",
    ].includes(table.node.id)
  );

  // Dynamo stream → Kafka is a no-op locally but still floods MiniStack watch logs.
  if (!isLocalAws) {
    new LambdaDynamoEventSource(scope, "postKafkaData", {
      entry: "services/app-api/handlers/kafka/postKafkaData.ts",
      handler: "handler",
      timeout: Duration.seconds(120),
      memorySize: 2048,
      retryAttempts: 2,
      vpc,
      vpcSubnets: { subnets: kafkaAuthorizedSubnets },
      securityGroups: [kafkaSecurityGroup],
      ...commonProps,
      tables: dataConnectTables,
    });
  }

  new Lambda(scope, "getUserById", {
    entry: "services/app-api/handlers/users/getUserById.ts",
    handler: "main",
    path: "/users/{userId}",
    method: "GET",
    ...commonProps,
  });

  new Lambda(scope, "listUsers", {
    entry: "services/app-api/handlers/users/listUsers.ts",
    handler: "main",
    path: "/users",
    method: "GET",
    ...commonProps,
  });

  new Lambda(scope, "determineCurrentUser", {
    entry: "services/app-api/handlers/users/determineCurrentUser.ts",
    handler: "main",
    path: "/determineCurrentUser",
    method: "POST",
    ...commonProps,
  });

  new Lambda(scope, "updateUser", {
    entry: "services/app-api/handlers/users/updateUser.ts",
    handler: "main",
    path: "/users/{userId}",
    method: "POST",
    ...commonProps,
  });

  new Lambda(scope, "getForm", {
    entry: "services/app-api/handlers/forms/getForm.ts",
    handler: "main",
    path: "/forms/{state}/{year}/{quarter}/{form}",
    method: "GET",
    ...commonProps,
  });

  new Lambda(scope, "listFormsForQuarter", {
    entry: "services/app-api/handlers/forms/listFormsForQuarter.ts",
    handler: "main",
    path: "/forms/{state}/{year}/{quarter}",
    method: "GET",
    ...commonProps,
  });

  new Lambda(scope, "updateTotals", {
    entry: "services/app-api/handlers/forms/updateTotals.ts",
    handler: "main",
    path: "/forms/{state}/{year}/{quarter}/{form}/totals",
    method: "POST",
    ...commonProps,
  });

  new Lambda(scope, "generateEnrollmentTotals", {
    entry: "services/app-api/handlers/admin/generateEnrollmentTotals.ts",
    handler: "main",
    path: "/admin/generate-totals",
    method: "POST",
    timeout: Duration.minutes(15),
    ...commonProps,
  });

  new Lambda(scope, "listFormsForState", {
    entry: "services/app-api/handlers/forms/listFormsForState.ts",
    handler: "main",
    path: "/forms/{state}",
    method: "GET",
    ...commonProps,
  });

  new Lambda(scope, "generateQuarterForms", {
    entry: "services/app-api/handlers/admin/generateQuarterForms.ts",
    handler: "main",
    path: "/admin/generate-forms",
    method: "POST",
    timeout: Duration.minutes(15),
    ...commonProps,
  });

  const generateQuarterFormsOnScheduleLambda = new Lambda(
    scope,
    "generateQuarterFormsOnSchedule",
    {
      entry: "services/app-api/handlers/admin/generateQuarterForms.ts",
      handler: "scheduled",
      timeout: Duration.minutes(15),
      ...commonProps,
    }
  ).lambda;

  const rule = new events.Rule(scope, "GenerateQuarterFormsOnScheduleRule", {
    schedule: events.Schedule.cron({
      minute: "0",
      hour: "0",
      day: "1",
      month: "1,4,7,10",
    }),
  });
  rule.addTarget(
    new targets.LambdaFunction(generateQuarterFormsOnScheduleLambda)
  );

  //   #
  //   # NOTE: The SEDS business owners have requested that the email flow to users be disabled, but would like to be
  //   # able to re-enable it at a future point (see: https://bit.ly/3w3mVmT). For now, scope handler will be commented out
  //   # and not removed.
  //   #
  //   # stateUsersEmail:
  //   #   handler: handlers/notification/stateUsers.main
  //   #   role: LambdaApiRole
  //   #   events:
  //   #     - http:
  //   #         path: notification/stateUsersEmail
  //   #         method: post
  //   #         cors: true
  //   #         authorizer: aws_iam
  //   #     - schedule:
  //   #         enabled: true
  //   #         rate: cron(0 0 1 */3 ? *)
  //   #
  //   # businessUsersEmail:
  //   #   handler: handlers/notification/businessUsers.main
  //   #   role: LambdaApiRole
  //   #   events:
  //   #     - http:
  //   #         path: notification/businessUsersEmail
  //   #         method: post
  //   #         cors: true
  //   #         authorizer: aws_iam
  //   #     - schedule:
  //   #         enabled: false
  //   #         rate: cron(0 0 1 */3 ? *)
  //   #
  //   # uncertified:
  //   #   handler: handlers/notification/uncertified.main
  //   #   role: LambdaApiRole
  //   #   events:
  //   #     - http:
  //   #         path: notification/uncertified
  //   #         method: post
  //   #         cors: true
  //   #         authorizer: aws_iam
  //   #

  new Lambda(scope, "updateForm", {
    entry: "services/app-api/handlers/forms/updateForm.ts",
    handler: "main",
    path: "/forms/{state}/{year}/{quarter}/{form}",
    method: "POST",
    ...commonProps,
  });

  new Lambda(scope, "getTemplate", {
    entry: "services/app-api/handlers/templates/getTemplate.ts",
    handler: "main",
    path: "/templates/{year}",
    method: "GET",
    ...commonProps,
  });

  new Lambda(scope, "listTemplateYears", {
    entry: "services/app-api/handlers/templates/listTemplateYears.ts",
    handler: "main",
    path: "/templates",
    method: "GET",
    ...commonProps,
  });

  new Lambda(scope, "updateTemplate", {
    entry: "services/app-api/handlers/templates/updateTemplate.ts",
    handler: "main",
    path: "/templates/{year}",
    method: "POST",
    ...commonProps,
  });
}
