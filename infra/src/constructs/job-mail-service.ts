import { Duration } from 'aws-cdk-lib';
import * as appscaling from 'aws-cdk-lib/aws-applicationautoscaling';
import * as cw from 'aws-cdk-lib/aws-cloudwatch';
import { ApplicationScalingAction, SnsAction } from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import { Construct } from 'constructs';
import type { EnvConfig } from '../config.js';
import type { JobMailStack } from '../stacks/job-mail-stack.js';
import type { PlatformStack } from '../stacks/platform-stack.js';
import { JOB_MAIL_SORTER_LOGIN } from './job-mail-sorter-access.js';
import { deployEnv, WORKERS_HEALTH_PORT } from './service-env.js';

/**
 * T-1013 section 3.3: one to six tasks, by the age of the oldest message. A task sorts eight side by
 * side; reading one takes about a tenth of a second of processor time (T-1014 load test).
 */
export const MAIL_SCALING = {
  minTasks: 1,
  maxTasks: 6,
  outAboveSeconds: 20,
  inBelowSeconds: 5,
  inMinutes: 15,
} as const;

interface JobMailServiceProps {
  readonly config: EnvConfig;
  readonly platform: PlatformStack;
  readonly jobMail: JobMailStack;
  /** The digest of the workers image: the mail service is a program of its own in it. */
  readonly image: string;
  readonly version: string;
}

/** The mail service (T-1014 part 3): `mail.js` of the workers image, under its own role and login. */
export class JobMailService extends Construct {
  constructor(scope: Construct, id: string, props: JobMailServiceProps) {
    super(scope, id);
    const service = new ecs.FargateService(this, 'Service', {
      serviceName: `autopilot-${props.config.name}-mail-workers`,
      cluster: props.platform.compute.cluster,
      taskDefinition: this.task(props),
      desiredCount: MAIL_SCALING.minTasks,
      platformVersion: ecs.FargatePlatformVersion.VERSION1_4,
      circuitBreaker: { enable: true, rollback: true },
      minHealthyPercent: 100,
      maxHealthyPercent: 200,
      securityGroups: [props.jobMail.sorter.securityGroup],
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      assignPublicIp: false,
      propagateTags: ecs.PropagatedTagSource.SERVICE,
      enableExecuteCommand: false,
    });
    if (props.config.name === 'prod') this.scale(service, props.jobMail);
    this.downAlarm(service, props.platform);
    this.tidyAlarms(props);
  }

  private task(props: JobMailServiceProps): ecs.FargateTaskDefinition {
    const { config, platform, image } = props;
    const { sorter } = props.jobMail;
    // Immutable: the job mail stack owns every statement on these roles.
    const role = (name: string, r: iam.IRole) =>
      iam.Role.fromRoleArn(this, name, r.roleArn, { mutable: false });
    const task = new ecs.FargateTaskDefinition(this, 'Task', {
      family: `autopilot-${config.name}-mail-workers`,
      cpu: 1024,
      memoryLimitMiB: 3072,
      runtimePlatform: {
        cpuArchitecture: ecs.CpuArchitecture.ARM64,
        operatingSystemFamily: ecs.OperatingSystemFamily.LINUX,
      },
      executionRole: role('Exec', sorter.executionRole),
      taskRole: role('Role', sorter.taskRole),
    });
    const linux = new ecs.LinuxParameters(this, 'Linux', { initProcessEnabled: true });
    linux.dropCapabilities(ecs.Capability.ALL);
    task.addContainer('mail-workers', {
      image: ecs.ContainerImage.fromRegistry(platform.registry.imageRef('workers', image)),
      command: ['/app/mail.js'],
      essential: true,
      user: '65532:65532',
      readonlyRootFilesystem: true,
      linuxParameters: linux,
      stopTimeout: Duration.seconds(30),
      ...this.settings(props),
      logging: ecs.LogDrivers.awsLogs({
        logGroup: sorter.logGroup,
        streamPrefix: 'mail-workers',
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

  private settings({ config, platform, jobMail, version }: JobMailServiceProps) {
    const { store, gate, region } = jobMail;
    const env = deployEnv(config);
    // By ARN, so that ECS adds no grant of its own: the execution role in the job mail stack has it.
    const secret = (name: string, s: secretsmanager.ISecret) =>
      secretsmanager.Secret.fromSecretCompleteArn(this, name, s.secretArn);
    return {
      environment: {
        ENV: env,
        AUTOPILOT_ENV: env,
        LOG_LEVEL: 'info',
        SERVICE_VERSION: version,
        DATABASE_URL: `postgres://${JOB_MAIL_SORTER_LOGIN}@${platform.database.instance.dbInstanceEndpointAddress}:5432/autopilot`,
        DB_IAM_AUTH: '1',
        AWS_REGION: region,
        JOB_MAIL_DOMAIN: jobMail.domain,
        JOB_MAIL_BUCKET: store.bucket.bucketName,
        // With the trip key, the sorter writes the text version of what the forwarder cannot send whole (T-1016).
        FWD_FROM: `replies@fwd.${jobMail.domain}`,
        JOB_MAIL_QUEUE_URL: store.queue.queueUrl,
        // The readable copy is made only once an operator adds JOB_MAIL_COPIES=1 (T-1015).
        JOB_MAIL_COPY_BUCKET: jobMail.copies.bucket.bucketName,
        JOB_MAIL_COPY_KEY_ID: jobMail.copies.key.keyArn,
        JOB_MAIL_SETUP_KEY_ID: jobMail.setupKey.key.keyArn,
        LLM_MODE: 'live',
        LLM_ALLOW_LIVE: '1',
        LLM_DAILY_CEILING_USD: String(config.llmDailyCeilingUsd),
      },
      secrets: {
        ANTHROPIC_API_KEY: ecs.Secret.fromSecretsManager(
          secret('ModelKey', platform.appSecrets.secrets['anthropic-api-key']),
          'ANTHROPIC_API_KEY',
        ),
        // The whole text, as the gate reads it: both must make the same hashes.
        JOB_MAIL_ADDRESS_KEY: ecs.Secret.fromSecretsManager(secret('AddressKey', gate.addressKey)),
        JOB_MAIL_TRIP_KEY: ecs.Secret.fromSecretsManager(
          secret('TripKey', jobMail.forward.tripKey),
        ),
        // Hashes of messages and senders: a secret of its own, replaceable (T-1017).
        JOB_MAIL_MESSAGE_KEY: ecs.Secret.fromSecretsManager(
          secret('MessageKey', jobMail.messageKey),
        ),
      },
    };
  }

  /** Missing data never changes the number of tasks, so a silent metric cannot take the service down. */
  private scale(service: ecs.FargateService, { store }: JobMailStack): void {
    const target = service.autoScaleTaskCount({
      minCapacity: MAIL_SCALING.minTasks,
      maxCapacity: MAIL_SCALING.maxTasks,
    });
    const metric = store.queue.metricApproximateAgeOfOldestMessage({
      period: Duration.minutes(1),
      statistic: 'Maximum',
    });
    const step = (id: string, change: number, cooldown: Duration): ApplicationScalingAction => {
      const action = new appscaling.StepScalingAction(this, `${id}Action`, {
        scalingTarget: target,
        adjustmentType: appscaling.AdjustmentType.CHANGE_IN_CAPACITY,
        metricAggregationType: appscaling.MetricAggregationType.MAXIMUM,
        cooldown,
      });
      action.addAdjustment(
        change > 0 ? { lowerBound: 0, adjustment: change } : { upperBound: 0, adjustment: change },
      );
      return new ApplicationScalingAction(action);
    };
    new cw.Alarm(this, 'BacklogHigh', {
      alarmDescription: `A reply has waited over ${String(MAIL_SCALING.outAboveSeconds)} seconds: add 2 mail tasks.`,
      metric,
      threshold: MAIL_SCALING.outAboveSeconds,
      comparisonOperator: cw.ComparisonOperator.GREATER_THAN_THRESHOLD,
      evaluationPeriods: 1,
      treatMissingData: cw.TreatMissingData.NOT_BREACHING,
    }).addAlarmAction(step('Out', 2, Duration.seconds(120)));
    new cw.Alarm(this, 'BacklogLow', {
      alarmDescription: `No reply has waited over ${String(MAIL_SCALING.inBelowSeconds)} seconds for ${String(MAIL_SCALING.inMinutes)} minutes: remove a mail task.`,
      metric,
      threshold: MAIL_SCALING.inBelowSeconds,
      comparisonOperator: cw.ComparisonOperator.LESS_THAN_THRESHOLD,
      evaluationPeriods: MAIL_SCALING.inMinutes,
      treatMissingData: cw.TreatMissingData.NOT_BREACHING,
    }).addAlarmAction(step('In', -1, Duration.seconds(300)));
  }

  /** The hourly clean-up speaks in two log lines (packages/inbox/src/job-mail/tidy.ts). */
  private tidyAlarms({ config, platform, jobMail }: JobMailServiceProps): void {
    for (const [id, line, alarm] of [
      [
        'NeedsALook',
        'job mail needs a look',
        {
          alarmDescription:
            'Page: a reply was not sorted within a day, its owner is unknown, or its owner was not told in 8 days. The log line has the counts. See docs/runbooks/inbound-mail.md section 7.',
          comparisonOperator: cw.ComparisonOperator.GREATER_THAN_THRESHOLD,
          threshold: 0,
          evaluationPeriods: 1,
          treatMissingData: cw.TreatMissingData.NOT_BREACHING,
        },
      ],
      [
        'NotTidied',
        'job mail tidied',
        {
          alarmDescription:
            'Page: the hourly clean-up of received mail has not worked for three hours. It keeps mail that somebody is still owed from the 21 day rule of the bucket. See docs/runbooks/inbound-mail.md section 7.',
          comparisonOperator: cw.ComparisonOperator.LESS_THAN_THRESHOLD,
          threshold: 1,
          evaluationPeriods: 3,
          treatMissingData: cw.TreatMissingData.BREACHING,
        },
      ],
    ] as const) {
      const metric = new logs.MetricFilter(this, `${id}Filter`, {
        logGroup: jobMail.sorter.logGroup,
        filterPattern: logs.FilterPattern.literal(`"${line}"`),
        metricNamespace: 'Autopilot/JobMail',
        metricName: `${config.name}-${id}`,
        metricValue: '1',
      }).metric({ statistic: 'Sum', period: Duration.hours(1) });
      new cw.Alarm(this, id, { metric, ...alarm }).addAlarmAction(
        new SnsAction(platform.alarmTopic),
      );
    }
  }

  private downAlarm(service: ecs.FargateService, platform: PlatformStack): void {
    new cw.Alarm(this, 'Down', {
      alarmDescription:
        "Page: no mail worker is running, so employers' replies wait (T-1014). None is lost for 21 days. " +
        'Check the service events and the mail-workers logs; docs/runbooks/inbound-mail.md.',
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
      threshold: MAIL_SCALING.minTasks,
      comparisonOperator: cw.ComparisonOperator.LESS_THAN_THRESHOLD,
      evaluationPeriods: 5,
      datapointsToAlarm: 5,
      treatMissingData: cw.TreatMissingData.BREACHING,
    }).addAlarmAction(new SnsAction(platform.alarmTopic));
  }
}
