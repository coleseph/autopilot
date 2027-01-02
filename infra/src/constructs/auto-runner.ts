import { Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as iam from 'aws-cdk-lib/aws-iam';
import type * as kms from 'aws-cdk-lib/aws-kms';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import { Construct } from 'constructs';
import type { EnvConfig } from '../config.js';

export interface AutoRunnerProps {
  readonly config: EnvConfig;
  readonly vpc: ec2.IVpc;
  readonly cluster: ecs.ICluster;
  /** Encrypts the hand-off bucket and the runner's logs. */
  readonly secretsKey: kms.IKey;
  readonly logKey: kms.IKey;
  readonly accessLogs: s3.IBucket;
  /** The attempt API's private endpoint the runner reports to (inside the VPC). */
  readonly attemptApiUrl: string;
  /**
   * True only when the runner's egress is isolated to the attempt API and the vendor domains
   * (part 3b). Prod refuses to build the runner without it.
   */
  readonly egressIsolated?: boolean;
  /** Use this security group for the tasks (the runner VPC's 443-only group) instead of a new one. */
  readonly securityGroup?: ec2.SecurityGroup;
  /**
   * The runner image as `<repo uri>@sha256:...` (CO-17: built, checked and scanned by the deploy
   * pipeline like the service images). Left out only when a synth has no `images` context; that
   * task definition names a tag no push ever creates, so it cannot start.
   */
  readonly image?: string;
}

/** The hand-off object prefix; the launcher writes one `<attemptId>.env` per attempt. */
export const HANDOFF_LOG_PREFIX = 'runner-handoff/';
const HANDOFF_PREFIX = 'attempts/';

/** Tag every runner task carries; the launcher may only stop tasks that have it. */
export const RUNNER_TAG = { key: 'autopilot:role', value: 'auto-runner' } as const;

/**
 * The Auto lane runner task (T-409 design section 5, part 3a). One Fargate task per attempt:
 * - read-only root filesystem, a scratch volume only at /tmp, non-root, every capability dropped;
 * - NO task role: the container holds no AWS credentials at all, so a compromised page cannot
 *   reach any AWS API (the metadata credentials endpoint has nothing to return);
 * - the attempt token never travels in `RunTask` overrides (CloudTrail logs them). The launcher
 *   writes it to a one-attempt env file in a short-lived bucket and passes only that object's
 *   ARN as `environmentFiles`; the task EXECUTION role (not the container) reads it once at start,
 *   and the launcher deletes the object on release (a 1-day lifecycle rule is the backstop);
 * - ENV is fixed in the task definition (prod runners are the only ones that can submit).
 *
 * Network isolation (egress limited to the attempt API and the vendor domains) is part 3b; until
 * it lands the construct is only deployed where `autoRunnerEnabled` is set, never in prod.
 */
export class AutoRunner extends Construct {
  public readonly taskDefinition: ecs.CfnTaskDefinition;
  public readonly securityGroup: ec2.SecurityGroup;
  public readonly handoff: s3.Bucket;
  public readonly executionRole: iam.Role;
  public readonly logGroup: logs.LogGroup;
  /** The task definition family; the launcher runs its latest active revision. */
  public readonly family: string;

  constructor(scope: Construct, id: string, props: AutoRunnerProps) {
    super(scope, id);
    if (props.config.name === 'prod' && props.egressIsolated !== true) {
      throw new Error(
        'The Auto runner cannot be deployed to prod until its egress is isolated (T-409 part 3b).',
      );
    }
    const { account, region } = Stack.of(this);
    const removalPolicy = props.config.retainData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY;

    this.logGroup = new logs.LogGroup(this, 'Logs', {
      retention: logs.RetentionDays.ONE_MONTH,
      encryptionKey: props.logKey,
      removalPolicy,
    });

    this.handoff = new s3.Bucket(this, 'Handoff', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      minimumTLSVersion: 1.2,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      versioned: true,
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: props.secretsKey,
      bucketKeyEnabled: true,
      // In the same stack as the log bucket CDK scopes the log delivery grant to this bucket. Across a
      // stack boundary it drops the scoping (no source ARN, no source account), so there the logging
      // is set below and the platform stack adds the scoped grant itself (`allowLogDelivery`).
      ...(this.logBucketIsLocal(props.accessLogs)
        ? { serverAccessLogsBucket: props.accessLogs, serverAccessLogsPrefix: HANDOFF_LOG_PREFIX }
        : {}),
      removalPolicy,
      autoDeleteObjects: !props.config.retainData,
      lifecycleRules: [
        {
          id: 'expire-attempt-env-files',
          prefix: HANDOFF_PREFIX,
          expiration: Duration.days(1),
          noncurrentVersionExpiration: Duration.days(1),
        },
        { id: 'abort-incomplete-uploads', abortIncompleteMultipartUploadAfter: Duration.days(1) },
      ],
    });

    if (!this.logBucketIsLocal(props.accessLogs)) {
      (this.handoff.node.defaultChild as s3.CfnBucket).loggingConfiguration = {
        destinationBucketName: props.accessLogs.bucketName,
        logFilePrefix: HANDOFF_LOG_PREFIX,
      };
    }

    if (props.securityGroup === undefined) {
      this.securityGroup = new ec2.SecurityGroup(this, 'Sg', {
        vpc: props.vpc,
        description: 'Auto runner: no ingress; HTTPS out only',
        allowAllOutbound: false,
      });
      this.securityGroup.addEgressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(443), 'HTTPS out');
    } else {
      this.securityGroup = props.securityGroup;
    }

    const ecsTasks = new iam.ServicePrincipal('ecs-tasks.amazonaws.com', {
      conditions: {
        ArnLike: { 'aws:SourceArn': `arn:aws:ecs:${region}:${account}:*` },
        StringEquals: { 'aws:SourceAccount': account },
      },
    });
    this.executionRole = new iam.Role(this, 'ExecutionRole', {
      assumedBy: ecsTasks,
      description: 'Auto runner execution: image pull, own logs, one-time env file read',
    });
    this.executionRole.addToPolicy(
      new iam.PolicyStatement({ actions: ['ecr:GetAuthorizationToken'], resources: ['*'] }),
    );
    this.executionRole.addToPolicy(
      new iam.PolicyStatement({
        actions: [
          'ecr:BatchCheckLayerAvailability',
          'ecr:GetDownloadUrlForLayer',
          'ecr:BatchGetImage',
        ],
        resources: [`arn:aws:ecr:${region}:${account}:repository/autopilot/runner`],
      }),
    );
    this.executionRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
        resources: [`${this.logGroup.logGroupArn}:*`],
      }),
    );
    this.executionRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'ReadAttemptEnvFile',
        actions: ['s3:GetObject'],
        resources: [this.handoff.arnForObjects(`${HANDOFF_PREFIX}*`)],
      }),
    );
    this.executionRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'ReadAttemptEnvFileBucketLocation',
        actions: ['s3:GetBucketLocation'],
        resources: [this.handoff.bucketArn],
      }),
    );
    this.executionRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'DecryptAttemptEnvFile',
        actions: ['kms:Decrypt'],
        resources: [props.secretsKey.keyArn],
        conditions: {
          StringEquals: {
            'kms:ViaService': `s3.${region}.amazonaws.com`,
            'kms:EncryptionContext:aws:s3:arn': this.handoff.bucketArn,
          },
        },
      }),
    );

    // Only the execution role may read a live token: a broad S3 read on an ops or admin role is
    // not enough (identity policies alone would allow it).
    this.handoff.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'OnlyRunnerExecutionRoleReadsAttemptEnvFiles',
        effect: iam.Effect.DENY,
        principals: [new iam.AnyPrincipal()],
        actions: ['s3:GetObject', 's3:GetObjectVersion'],
        resources: [this.handoff.arnForObjects(`${HANDOFF_PREFIX}*`)],
        conditions: { ArnNotEquals: { 'aws:PrincipalArn': this.executionRole.roleArn } },
      }),
    );

    const repositoryUri = `${account}.dkr.ecr.${region}.amazonaws.com/autopilot/runner`;
    this.family = `autopilot-${props.config.name}-auto-runner`;
    this.taskDefinition = new ecs.CfnTaskDefinition(this, 'Task', {
      family: this.family,
      requiresCompatibilities: ['FARGATE'],
      networkMode: 'awsvpc',
      cpu: '1024',
      memory: '2048',
      runtimePlatform: { cpuArchitecture: 'ARM64', operatingSystemFamily: 'LINUX' },
      executionRoleArn: this.executionRole.roleArn,
      // No taskRoleArn on purpose: the container has no AWS credentials.
      volumes: [{ name: 'scratch' }],
      containerDefinitions: [
        {
          name: 'runner',
          image: props.image ?? `${repositoryUri}:not-deployed`,
          essential: true,
          // The image's own user (deploy/images/runner.Dockerfile).
          user: '65532:65532',
          readonlyRootFilesystem: true,
          stopTimeout: 120,
          environment: [
            { name: 'ENV', value: props.config.name === 'prod' ? 'prod' : 'staging' },
            { name: 'ATTEMPT_API_URL', value: props.attemptApiUrl },
          ],
          mountPoints: [{ sourceVolume: 'scratch', containerPath: '/tmp', readOnly: false }],
          linuxParameters: {
            initProcessEnabled: true,
            capabilities: { drop: ['ALL'] },
          },
          logConfiguration: {
            logDriver: 'awslogs',
            options: {
              'awslogs-group': this.logGroup.logGroupName,
              'awslogs-region': region,
              'awslogs-stream-prefix': 'runner',
            },
          },
        },
      ],
    });
  }

  /**
   * The launcher (the general workers' task role) may start this task definition on the cluster,
   * stop its tasks, hand off one env file per attempt and delete it, and pass only the execution
   * role. It cannot read the env files back.
   */
  private logBucketIsLocal(accessLogs: s3.IBucket): boolean {
    return Stack.of(accessLogs) === Stack.of(this);
  }

  /**
   * Lets S3 write this bucket's access logs into `accessLogs` when that bucket is in another stack,
   * with the same two conditions CDK adds in one stack: only this bucket, only this account. Call it
   * from the stack that owns `accessLogs`; it adds nothing when the bucket is in this stack.
   */
  allowLogDelivery(accessLogs: s3.Bucket): void {
    if (this.logBucketIsLocal(accessLogs)) return;
    accessLogs.addToResourcePolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        principals: [new iam.ServicePrincipal('logging.s3.amazonaws.com')],
        actions: ['s3:PutObject'],
        resources: [accessLogs.arnForObjects(`${HANDOFF_LOG_PREFIX}*`)],
        conditions: {
          ArnLike: { 'aws:SourceArn': this.handoff.bucketArn },
          StringEquals: { 'aws:SourceAccount': this.handoff.env.account },
        },
      }),
    );
  }

  grantLauncher(grantee: iam.IGrantable, cluster: ecs.ICluster, secretsKey: kms.IKey): void {
    const { account, region } = Stack.of(this);
    const principal = grantee.grantPrincipal;
    principal.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'RunAutoRunner',
        actions: ['ecs:RunTask'],
        resources: [`arn:aws:ecs:${region}:${account}:task-definition/${this.family}:*`],
        conditions: {
          ArnEquals: { 'ecs:cluster': cluster.clusterArn },
          StringEquals: { [`aws:RequestTag/${RUNNER_TAG.key}`]: RUNNER_TAG.value },
        },
      }),
    );
    principal.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'TagRunnerTasksAtLaunch',
        actions: ['ecs:TagResource'],
        resources: [`arn:aws:ecs:${region}:${account}:task/${cluster.clusterName}/*`],
        conditions: { StringEquals: { 'ecs:CreateAction': 'RunTask' } },
      }),
    );
    principal.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'StopAutoRunner',
        actions: ['ecs:StopTask'],
        resources: [`arn:aws:ecs:${region}:${account}:task/${cluster.clusterName}/*`],
        // Only runner tasks: the general workers (which parse hostile input) cannot stop the API.
        conditions: { StringEquals: { [`aws:ResourceTag/${RUNNER_TAG.key}`]: RUNNER_TAG.value } },
      }),
    );
    principal.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'WatchAutoRunner',
        actions: ['ecs:DescribeTasks'],
        resources: [`arn:aws:ecs:${region}:${account}:task/${cluster.clusterName}/*`],
      }),
    );
    principal.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'PassRunnerExecutionRole',
        actions: ['iam:PassRole'],
        resources: [this.executionRole.roleArn],
        conditions: { StringEquals: { 'iam:PassedToService': 'ecs-tasks.amazonaws.com' } },
      }),
    );
    principal.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'ListAttemptEnvFileVersions',
        actions: ['s3:ListBucketVersions'],
        resources: [this.handoff.bucketArn],
        // Release lists the versions of one attempt's file to delete every one of them.
        conditions: { StringLike: { 's3:prefix': `${HANDOFF_PREFIX}*` } },
      }),
    );
    principal.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'HandOffAttemptEnvFile',
        actions: ['s3:PutObject', 's3:DeleteObject', 's3:DeleteObjectVersion'],
        resources: [this.handoff.arnForObjects(`${HANDOFF_PREFIX}*`)],
      }),
    );
    principal.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'EncryptAttemptEnvFile',
        actions: ['kms:GenerateDataKey', 'kms:Encrypt'],
        resources: [secretsKey.keyArn],
        conditions: {
          StringEquals: {
            'kms:ViaService': `s3.${region}.amazonaws.com`,
            'kms:EncryptionContext:aws:s3:arn': this.handoff.bucketArn,
          },
        },
      }),
    );
  }
}
