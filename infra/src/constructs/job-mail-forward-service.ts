import { Duration } from 'aws-cdk-lib';
import * as cw from 'aws-cdk-lib/aws-cloudwatch';
import { SnsAction } from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import { Construct } from 'constructs';
import type { EnvConfig } from '../config.js';
import type { JobMailStack } from '../stacks/job-mail-stack.js';
import type { PlatformStack } from '../stacks/platform-stack.js';
import { forwardFrom, JOB_MAIL_FORWARDER_LOGIN } from './job-mail-forwarder-access.js';
import { deployEnv, WORKERS_HEALTH_PORT } from './service-env.js';

/** One task in dev, two in production, small: each sends at most 5 at a time (T-1016 section 9). */
export const FORWARD_TASKS = { dev: 1, prod: 2 } as const;
/** The SES tenant's name: the runbook makes it, CloudFormation cannot (docs/runbooks/inbound-mail.md). */
export const forwardTenantName = (envName: string): string =>
  `autopilot-${envName}-job-mail-forward`;

interface JobMailForwardServiceProps {
  readonly config: EnvConfig;
  readonly platform: PlatformStack;
  readonly jobMail: JobMailStack;
  /** The digest of the workers image: the forwarder is a program of its own in it. */
  readonly image: string;
  readonly version: string;
}

/** The forwarder (T-1016): `forward.js` of the workers image, under its own role and login. */
export class JobMailForwardService extends Construct {
  constructor(scope: Construct, id: string, props: JobMailForwardServiceProps) {
    super(scope, id);
    const { config, platform, jobMail } = props;
    const service = new ecs.FargateService(this, 'Service', {
      serviceName: `autopilot-${config.name}-mail-forwarder`,
      cluster: platform.compute.cluster,
      taskDefinition: this.task(props),
      desiredCount: config.name === 'prod' ? FORWARD_TASKS.prod : FORWARD_TASKS.dev,
      platformVersion: ecs.FargatePlatformVersion.VERSION1_4,
      circuitBreaker: { enable: true, rollback: true },
      minHealthyPercent: 100,
      maxHealthyPercent: 200,
      securityGroups: [jobMail.forwarder.securityGroup],
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      assignPublicIp: false,
      propagateTags: ecs.PropagatedTagSource.SERVICE,
      enableExecuteCommand: false,
    });
    this.alarms(service, props);
  }

  private task(props: JobMailForwardServiceProps): ecs.FargateTaskDefinition {
    const { config, platform, image, jobMail } = props;
    const { forwarder } = jobMail;
    // Immutable: the job mail stack owns every statement on these roles.
    const role = (name: string, r: iam.IRole) =>
      iam.Role.fromRoleArn(this, name, r.roleArn, { mutable: false });
    const task = new ecs.FargateTaskDefinition(this, 'Task', {
      family: `autopilot-${config.name}-mail-forwarder`,
      cpu: 256,
      memoryLimitMiB: 1024,
      runtimePlatform: {
        cpuArchitecture: ecs.CpuArchitecture.ARM64,
        operatingSystemFamily: ecs.OperatingSystemFamily.LINUX,
      },
      executionRole: role('Exec', forwarder.executionRole),
      taskRole: role('Role', forwarder.taskRole),
    });
    const linux = new ecs.LinuxParameters(this, 'Linux', { initProcessEnabled: true });
    linux.dropCapabilities(ecs.Capability.ALL);
    const env = deployEnv(config);
    task.addContainer('mail-forwarder', {
      image: ecs.ContainerImage.fromRegistry(platform.registry.imageRef('workers', image)),
      command: ['/app/forward.js'],
      essential: true,
      user: '65532:65532',
      readonlyRootFilesystem: true,
      linuxParameters: linux,
      stopTimeout: Duration.seconds(30),
      environment: {
        ENV: env,
        AUTOPILOT_ENV: env,
        LOG_LEVEL: 'info',
        SERVICE_VERSION: props.version,
        DATABASE_URL: `postgres://${JOB_MAIL_FORWARDER_LOGIN}@${platform.database.instance.dbInstanceEndpointAddress}:5432/autopilot`,
        DB_IAM_AUTH: '1',
        AWS_REGION: jobMail.region,
        JOB_MAIL_DOMAIN: jobMail.domain,
        JOB_MAIL_BUCKET: jobMail.store.bucket.bucketName,
        FWD_FROM: forwardFrom(jobMail.domain),
        FWD_CONFIGURATION_SET: jobMail.forward.configurationSet.configurationSetName,
        FWD_TENANT: forwardTenantName(config.name),
        FWD_EVENT_QUEUE_URL: jobMail.forward.queue.queueUrl,
      },
      secrets: {
        // By ARN, so that ECS adds no grant of its own: the execution role in the job mail stack has it.
        JOB_MAIL_TRIP_KEY: ecs.Secret.fromSecretsManager(
          secretsmanager.Secret.fromSecretCompleteArn(
            this,
            'TripKey',
            jobMail.forward.tripKey.secretArn,
          ),
        ),
      },
      logging: ecs.LogDrivers.awsLogs({
        logGroup: forwarder.logGroup,
        streamPrefix: 'mail-forwarder',
      }),
      healthCheck: {
        command: [
          'CMD',
          '/nodejs/bin/node',
          '/app/healthcheck.mjs',
          `http://127.0.0.1:${String(WORKERS_HEALTH_PORT)}/readyz`,
        ],
        interval: Duration.seconds(15),
        timeout: Duration.seconds(5),
        retries: 3,
        startPeriod: Duration.seconds(30),
      },
    });
    return task;
  }

  private alarms(
    service: ecs.FargateService,
    { config, platform, jobMail }: JobMailForwardServiceProps,
  ): void {
    const page = (id: string, alarm: cw.AlarmProps): void => {
      new cw.Alarm(this, id, alarm).addAlarmAction(new SnsAction(platform.alarmTopic));
    };
    page('Down', {
      alarmName: `autopilot-${config.name}-job-mail-forwarder-down`,
      alarmDescription:
        'Page: no forwarder task has run for five minutes, so no reply is sent to anybody. Nothing is lost: it waits in the bucket. docs/runbooks/inbound-mail.md section 10.',
      metric: new cw.Metric({
        namespace: 'ECS/ContainerInsights',
        metricName: 'RunningTaskCount',
        dimensionsMap: {
          ClusterName: platform.compute.cluster.clusterName,
          ServiceName: service.serviceName,
        },
        statistic: 'Minimum',
        period: Duration.minutes(1),
      }),
      threshold: 1,
      comparisonOperator: cw.ComparisonOperator.LESS_THAN_THRESHOLD,
      evaluationPeriods: 5,
      datapointsToAlarm: 5,
      treatMissingData: cw.TreatMissingData.BREACHING,
    });
    page('EventsDeadLetter', {
      alarmName: `autopilot-${config.name}-job-mail-forward-events-dlq`,
      alarmDescription:
        "Page: SES's word on a forward failed five times and is not read. The message may be sent again after 26 hours. docs/runbooks/inbound-mail.md section 10.",
      metric: jobMail.forward.deadLetters.metricApproximateNumberOfMessagesVisible({
        period: Duration.minutes(1),
        statistic: 'Maximum',
      }),
      threshold: 0,
      comparisonOperator: cw.ComparisonOperator.GREATER_THAN_THRESHOLD,
      evaluationPeriods: 1,
      treatMissingData: cw.TreatMissingData.NOT_BREACHING,
    });
    // The sweep of the forwarder logs one line when it holds mail that SES never reported on (loop.ts).
    const silent = new logs.MetricFilter(this, 'SilentFilter', {
      logGroup: jobMail.forwarder.logGroup,
      filterPattern: logs.FilterPattern.literal('"forward silent"'),
      metricNamespace: 'Autopilot/JobMail',
      metricName: `${config.name}-ForwardSilent`,
      metricValue: '1',
    }).metric({ statistic: 'Sum', period: Duration.minutes(5) });
    // One line a minute says the loop is alive; a warning says the oldest due message waited over 5 minutes.
    const line = (id: string, text: string, period: Duration): cw.IMetric =>
      new logs.MetricFilter(this, id, {
        logGroup: jobMail.forwarder.logGroup,
        filterPattern: logs.FilterPattern.literal(`"${text}"`),
        metricNamespace: 'Autopilot/JobMail',
        metricName: `${config.name}-${id}`,
        metricValue: '1',
      }).metric({ statistic: 'Sum', period });
    page('Overdue', {
      alarmName: `autopilot-${config.name}-job-mail-forward-overdue`,
      alarmDescription:
        'Page: a reply has waited over five minutes to be forwarded. docs/runbooks/inbound-mail.md section 10.',
      metric: line('OverdueFilter', 'forward overdue', Duration.minutes(5)),
      threshold: 0,
      comparisonOperator: cw.ComparisonOperator.GREATER_THAN_THRESHOLD,
      evaluationPeriods: 1,
      treatMissingData: cw.TreatMissingData.NOT_BREACHING,
    });
    page('Stalled', {
      alarmName: `autopilot-${config.name}-job-mail-forward-stalled`,
      alarmDescription:
        'Page: the forwarder has not reported for five minutes, although a task runs. docs/runbooks/inbound-mail.md section 10.',
      metric: line('TickFilter', 'forward tick', Duration.minutes(1)),
      threshold: 1,
      comparisonOperator: cw.ComparisonOperator.LESS_THAN_THRESHOLD,
      evaluationPeriods: 5,
      datapointsToAlarm: 5,
      treatMissingData: cw.TreatMissingData.BREACHING,
    });
    page('Silent', {
      alarmName: `autopilot-${config.name}-job-mail-forward-silent`,
      alarmDescription:
        'Page: SES took a forward and said nothing for 26 hours; it is held as unhandled. docs/runbooks/inbound-mail.md section 10.',
      metric: silent,
      threshold: 0,
      comparisonOperator: cw.ComparisonOperator.GREATER_THAN_THRESHOLD,
      evaluationPeriods: 1,
      treatMissingData: cw.TreatMissingData.NOT_BREACHING,
    });
  }
}
