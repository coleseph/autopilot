import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import * as cw from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as kms from 'aws-cdk-lib/aws-kms';
import type * as sns from 'aws-cdk-lib/aws-sns';
import { Construct } from 'constructs';
import type { EnvConfig } from '../config.js';

export const BREAKGLASS_NAMESPACE = 'Autopilot/Security';
export const BREAKGLASS_DB_LOGIN = 'autopilot_breakglass_login';
/** AWS caps a role session that one role assumes from another at one hour (role chaining). */
export const BREAKGLASS_MAX_SESSION = Duration.hours(1);

export interface BreakglassProps {
  readonly config: EnvConfig;
  /** The telemetry key, for the broker's log group. */
  readonly logKey: kms.IKey;
  /** CloudWatch Logs copy of the account trail, for the AssumeRole alarm. */
  readonly trailLogGroup: logs.ILogGroup;
  readonly topic: sns.ITopic;
  readonly dbInstanceResourceId: string;
  /** The privacy workers' log group: the review job's run and page lines land here. */
  readonly reviewLogGroup: logs.ILogGroup;
}

/**
 * Break-glass access (docs/design/T-512.md section 6, AB-13). Three principals and one table:
 * - `broker`: a Lambda that owns the request table and is the only principal the access role trusts;
 * - `role` (`autopilot-breakglass-<env>`): can connect to the database as the read-only
 *   `autopilot_breakglass_login` and nothing else, with an explicit deny on every KMS use so S3 and E
 *   class columns stay ciphertext whatever is added later;
 * - `consoleRole`: what the admin console runs as; it may invoke the broker and nothing else here.
 * An alarm pages on every AssumeRole of the access role.
 *
 * The network path is the `Bastion` construct (an SSM port forward, bastion.ts); the account-level
 * deny of every other `rds-db:connect` is the organization SCP in org-guardrails.ts.
 */
export class Breakglass extends Construct {
  public readonly table: dynamodb.Table;
  public readonly broker: lambda.Function;
  public readonly role: iam.Role;
  public readonly consoleRole: iam.Role;
  /** The review job's function: lists finished sessions and marks them reviewed; cannot issue access. */
  public readonly reviewer: lambda.Function;
  public readonly alarm: cw.Alarm;
  /** Pages when the review job needs a person (a session it could not review, or findings). */
  public readonly reviewPageAlarm: cw.Alarm;
  /** Pages when the review job has not run for three hours (missing data counts as a breach). */
  public readonly reviewHeartbeatAlarm: cw.Alarm;

  /**
   * What the review job's role needs: invoke the review function, and read the database's pgaudit log
   * group, only that one (`/aws/rds/instance/<id>/postgresql`, which RDS creates).
   */
  grantReviewJob(role: iam.IRole, dbInstanceIdentifier: string): void {
    this.grantReviewInvoke(role);
    const { account, region } = Stack.of(this);
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'ReadDatabaseAuditLog',
        actions: ['logs:FilterLogEvents', 'logs:DescribeLogStreams'],
        resources: [
          `arn:aws:logs:${region}:${account}:log-group:/aws/rds/instance/${dbInstanceIdentifier}/postgresql:*`,
        ],
      }),
    );
  }

  /**
   * Lets the admin console's task role invoke the broker (CO-15). The services stack calls this only
   * once `breakglassReview` is `live`: the review job has run green in this environment.
   */
  grantConsoleInvoke(role: iam.IRole): void {
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'InvokeBreakglassBroker',
        actions: ['lambda:InvokeFunction'],
        resources: [this.broker.functionArn],
      }),
    );
  }

  /** Lets a role invoke the review function and nothing else of the break-glass set. */
  grantReviewInvoke(role: iam.IRole): void {
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'InvokeBreakglassReviewer',
        actions: ['lambda:InvokeFunction'],
        resources: [this.reviewer.functionArn],
      }),
    );
  }

  constructor(scope: Construct, id: string, props: BreakglassProps) {
    super(scope, id);
    const { account, region } = Stack.of(this);
    const removal = props.config.retainData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY;
    const envName = props.config.name;

    // A key of its own for the table and the Lambda's environment: the broker needs no grant on the
    // user data key, whose Decrypts are alarmed (ADR-0026). Requests hold incident ids, staff ids and
    // emails, no user data.
    const key = new kms.Key(this, 'Key', {
      alias: `alias/autopilot/${envName}/breakglass`,
      description: `Autopilot ${envName}: break-glass request table and broker environment`,
      enableKeyRotation: true,
      rotationPeriod: Duration.days(365),
      pendingWindow: Duration.days(30),
      removalPolicy: removal,
    });
    this.table = new dynamodb.Table(this, 'Requests', {
      tableName: `autopilot-${envName}-breakglass-requests`,
      partitionKey: { name: 'id', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      encryption: dynamodb.TableEncryption.CUSTOMER_MANAGED,
      encryptionKey: key,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      timeToLiveAttribute: 'expiresAt',
      deletionProtection: props.config.retainData,
      removalPolicy: removal,
    });

    const logGroup = new logs.LogGroup(this, 'BrokerLogs', {
      retention: logs.RetentionDays.ONE_YEAR,
      encryptionKey: props.logKey,
      removalPolicy: removal,
    });
    const brokerRole = new iam.Role(this, 'BrokerRole', {
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
      description: 'Break-glass broker: its own table and AssumeRole of the access role only',
    });
    brokerRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'OwnLogsOnly',
        actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
        resources: [logGroup.logGroupArn, `${logGroup.logGroupArn}:*`],
      }),
    );
    brokerRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'RequestTable',
        actions: ['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:UpdateItem', 'dynamodb:Scan'],
        resources: [this.table.tableArn],
      }),
    );

    key.grant(brokerRole, 'kms:Decrypt', 'kms:GenerateDataKey', 'kms:DescribeKey');

    this.role = new iam.Role(this, 'AccessRole', {
      roleName: `autopilot-breakglass-${envName}`,
      description: 'Break-glass: read-only database login for an approved incident; no key use',
      assumedBy: new iam.ArnPrincipal(brokerRole.roleArn).withSessionTags(),
      maxSessionDuration: BREAKGLASS_MAX_SESSION,
    });
    // SourceIdentity names the person on every CloudTrail and database-auth event and survives chaining.
    this.role.assumeRolePolicy?.addStatements(
      new iam.PolicyStatement({
        principals: [new iam.ArnPrincipal(brokerRole.roleArn)],
        actions: ['sts:SetSourceIdentity'],
      }),
    );
    this.role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'ReadOnlyDatabaseLogin',
        actions: ['rds-db:connect'],
        resources: [
          `arn:aws:rds-db:${region}:${account}:dbuser:${props.dbInstanceResourceId}/${BREAKGLASS_DB_LOGIN}`,
        ],
      }),
    );
    this.role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'NoKeyUse',
        effect: iam.Effect.DENY,
        actions: [
          'kms:Decrypt',
          'kms:Encrypt',
          'kms:ReEncryptFrom',
          'kms:ReEncryptTo',
          'kms:GenerateDataKey',
          'kms:GenerateDataKeyWithoutPlaintext',
          'kms:CreateGrant',
        ],
        resources: ['*'],
      }),
    );
    brokerRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'AssumeAccessRole',
        actions: ['sts:AssumeRole', 'sts:TagSession'],
        resources: [this.role.roleArn],
      }),
    );

    this.broker = new lambda.Function(this, 'Broker', {
      description:
        'T-512 break-glass broker: requests, approvals and the only AssumeRole of the access role',
      runtime: lambda.Runtime.NODEJS_26_X,
      architecture: lambda.Architecture.ARM_64,
      handler: 'index.handler',
      code: lambda.Code.fromAsset(
        path.join(path.dirname(fileURLToPath(import.meta.url)), '../../lambda/breakglass-broker'),
        { exclude: ['*.d.mts'] },
      ),
      role: brokerRole,
      environmentEncryption: key,
      memorySize: 256,
      timeout: Duration.seconds(15),
      reservedConcurrentExecutions: 5,
      logGroup,
      retryAttempts: 0,
      environment: {
        TABLE_NAME: this.table.tableName,
        BREAKGLASS_ROLE_ARN: this.role.roleArn,
        BREAKGLASS_ENVIRONMENT: envName === 'prod' ? 'prod' : 'staging',
      },
    });

    // The review job's function: same code, other operations, and a role with no STS and no table writes
    // beyond marking a review. The console's role cannot invoke it, so the console cannot hide a session.
    const reviewerLogs = new logs.LogGroup(this, 'ReviewerLogs', {
      retention: logs.RetentionDays.ONE_YEAR,
      encryptionKey: props.logKey,
      removalPolicy: removal,
    });
    const reviewerRole = new iam.Role(this, 'ReviewerRole', {
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
      description: 'Break-glass review function: reads requests and marks them reviewed',
    });
    reviewerRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'OwnLogsOnly',
        actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
        resources: [reviewerLogs.logGroupArn, `${reviewerLogs.logGroupArn}:*`],
      }),
    );
    reviewerRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'RequestTableRead',
        actions: ['dynamodb:GetItem', 'dynamodb:Scan'],
        resources: [this.table.tableArn],
      }),
    );
    // Defense in depth: even a bug in the function cannot rewrite who requested or approved a session.
    reviewerRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'MarkReviewedOnly',
        actions: ['dynamodb:UpdateItem'],
        resources: [this.table.tableArn],
        conditions: {
          'ForAllValues:StringEquals': {
            'dynamodb:Attributes': ['id', 'status', 'reviewedAt', 'expiresAt'],
          },
        },
      }),
    );
    key.grant(reviewerRole, 'kms:Decrypt', 'kms:GenerateDataKey', 'kms:DescribeKey');
    this.reviewer = new lambda.Function(this, 'Reviewer', {
      description: 'T-512 break-glass review: due sessions and the reviewed mark (no access issue)',
      runtime: lambda.Runtime.NODEJS_26_X,
      architecture: lambda.Architecture.ARM_64,
      handler: 'index.handler',
      code: lambda.Code.fromAsset(
        path.join(path.dirname(fileURLToPath(import.meta.url)), '../../lambda/breakglass-broker'),
        { exclude: ['*.d.mts'] },
      ),
      role: reviewerRole,
      environmentEncryption: key,
      memorySize: 256,
      timeout: Duration.seconds(15),
      reservedConcurrentExecutions: 2,
      logGroup: reviewerLogs,
      retryAttempts: 0,
      environment: {
        TABLE_NAME: this.table.tableName,
        BREAKGLASS_ROLE_ARN: this.role.roleArn,
        BREAKGLASS_ENVIRONMENT: envName === 'prod' ? 'prod' : 'staging',
        BROKER_MODE: 'review',
      },
    });

    this.consoleRole = new iam.Role(this, 'ConsoleRole', {
      assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com').withConditions({
        StringEquals: { 'aws:SourceAccount': account },
      }),
      description: 'Admin console task: may invoke the break-glass broker, nothing else here',
    });
    this.consoleRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'InvokeBreakglassBroker',
        actions: ['lambda:InvokeFunction'],
        resources: [this.broker.functionArn],
      }),
    );

    // Every AssumeRole of the access role pages: it should be rare and always have an incident.
    const metricName = 'BreakglassAssumeRole';
    new logs.MetricFilter(this, 'AssumeRoleFilter', {
      logGroup: props.trailLogGroup,
      filterPattern: logs.FilterPattern.all(
        logs.FilterPattern.stringValue('$.eventSource', '=', 'sts.amazonaws.com'),
        logs.FilterPattern.stringValue('$.eventName', '=', 'AssumeRole'),
        logs.FilterPattern.stringValue('$.requestParameters.roleArn', '=', this.role.roleArn),
      ),
      metricNamespace: BREAKGLASS_NAMESPACE,
      metricName,
      metricValue: '1',
    });
    this.alarm = new cw.Alarm(this, 'AssumeRoleAlarm', {
      alarmName: `autopilot-${envName}-${metricName}`,
      alarmDescription:
        'Break-glass access was issued. Match it to an approved request (staff audit: breakglass.issue) ' +
        'and an incident; if there is none, treat it as a compromise of the broker.',
      metric: new cw.Metric({
        namespace: BREAKGLASS_NAMESPACE,
        metricName,
        statistic: 'Sum',
        period: Duration.minutes(5),
      }),
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cw.TreatMissingData.NOT_BREACHING,
    });
    this.alarm.addAlarmAction(new cwActions.SnsAction(props.topic));

    // The review job (apps/workers/src/breakglass/aws.ts) logs one `breakglass.review.run` line per run
    // and one `breakglass.review.page` line per page. A job that never runs would otherwise be silent.
    const reviewMetric = (name: string, event: string, metricName: string): cw.Metric => {
      new logs.MetricFilter(this, name, {
        logGroup: props.reviewLogGroup,
        filterPattern: logs.FilterPattern.stringValue('$.event', '=', event),
        metricNamespace: BREAKGLASS_NAMESPACE,
        metricName,
        metricValue: '1',
      });
      return new cw.Metric({
        namespace: BREAKGLASS_NAMESPACE,
        metricName,
        statistic: 'Sum',
        period: Duration.hours(1),
      });
    };
    this.reviewPageAlarm = new cw.Alarm(this, 'ReviewPageAlarm', {
      alarmName: `autopilot-${envName}-BreakglassReviewPage`,
      alarmDescription:
        'The break-glass review needs a person: a finished session was not reviewed within 24 hours, or its ' +
        'findings need incident response. List due sessions with the review function and see ' +
        'docs/runbooks/incident-response.md.',
      metric: reviewMetric('ReviewPageFilter', 'breakglass.review.page', 'BreakglassReviewPage'),
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cw.TreatMissingData.NOT_BREACHING,
    });
    this.reviewHeartbeatAlarm = new cw.Alarm(this, 'ReviewHeartbeatAlarm', {
      alarmName: `autopilot-${envName}-BreakglassReviewHeartbeat`,
      alarmDescription:
        'The break-glass review job has not run for three hours. Sessions are going unreviewed: check the ' +
        'privacy workers service, its scheduled jobs and BREAKGLASS_REVIEW_FUNCTION / BREAKGLASS_DB_LOG_GROUP.',
      metric: reviewMetric('ReviewRunFilter', 'breakglass.review.run', 'BreakglassReviewRun'),
      threshold: 1,
      evaluationPeriods: 3,
      comparisonOperator: cw.ComparisonOperator.LESS_THAN_THRESHOLD,
      treatMissingData: cw.TreatMissingData.BREACHING,
    });
    // Break-glass is not used outside prod, so in dev the heartbeat would alarm for ever: no action there.
    if (envName === 'prod')
      for (const a of [this.reviewPageAlarm, this.reviewHeartbeatAlarm])
        a.addAlarmAction(new cwActions.SnsAction(props.topic));
  }
}
