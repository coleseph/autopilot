import { RemovalPolicy, Stack } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as iam from 'aws-cdk-lib/aws-iam';
import type * as kms from 'aws-cdk-lib/aws-kms';
import * as logs from 'aws-cdk-lib/aws-logs';
import type * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import { Construct } from 'constructs';
import { taskRoleName } from '../org-guardrails.js';
import { APPLICATION_PREFIX, TEXT_PREFIX, type JobMailStore } from './job-mail-store.js';

/** The sorter's own login (migration t1014_job_mail): its grants are listed in db-iam.md. */
export const JOB_MAIL_SORTER_LOGIN = 'autopilot_mail_login';

interface JobMailSorterAccessProps {
  readonly envName: string;
  readonly vpc: ec2.IVpc;
  readonly store: JobMailStore;
  readonly databaseSecurityGroupId: string;
  readonly databaseResourceId: string;
  readonly logKey: kms.IKey;
  readonly secretsKey: kms.IKey;
  /** Read by ECS at start and never by the process: the address key and the model's key. */
  readonly secrets: readonly secretsmanager.ISecret[];
  readonly retainData: boolean;
}

/**
 * What the mail service may do (T-1013 section 3.3, T-1014 AC 8): take from its one queue, open and
 * delete mail in its one bucket, and log in as its own login. It reads what strangers write, so it
 * has no right to send, no other key, no other bucket and no Google token. The service itself stands in
 * the services stack, with the image of the deploy.
 */
export class JobMailSorterAccess extends Construct {
  public readonly taskRole: iam.Role;
  public readonly executionRole: iam.Role;
  public readonly securityGroup: ec2.SecurityGroup;
  public readonly logGroup: logs.LogGroup;

  constructor(scope: Construct, id: string, props: JobMailSorterAccessProps) {
    super(scope, id);
    const { account, region } = Stack.of(this);
    this.logGroup = new logs.LogGroup(this, 'Logs', {
      retention: logs.RetentionDays.THREE_MONTHS,
      encryptionKey: props.logKey,
      removalPolicy: props.retainData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
    });
    const assumedBy = new iam.ServicePrincipal('ecs-tasks.amazonaws.com', {
      conditions: {
        ArnLike: { 'aws:SourceArn': `arn:aws:ecs:${region}:${account}:*` },
        StringEquals: { 'aws:SourceAccount': account },
      },
    });
    this.taskRole = new iam.Role(this, 'TaskRole', {
      // The name the key alarm spares, and the organization policy lets into the database.
      roleName: taskRoleName(props.envName, 'mail-workers'),
      assumedBy,
      description: 'Mail service: its queue, its bucket and its database login; cannot send',
    });
    this.executionRole = new iam.Role(this, 'ExecutionRole', {
      assumedBy,
      description: 'ECS task execution (mail service): image pull, logs, two secrets',
    });
    this.grantTask(props);
    this.grantExecution(props);
    this.securityGroup = this.network(props);
  }

  private grantTask({ store, databaseResourceId }: JobMailSorterAccessProps): void {
    const { account, region } = Stack.of(this);
    for (const statement of [
      {
        sid: 'MailTake',
        actions: ['s3:GetObject', 's3:DeleteObject'],
        resources: [store.bucket.arnForObjects('*')],
      },
      // The clean-up writes a message anew that somebody is still owed (T-1013 section 3.5). Way 1 only.
      {
        sid: 'MailKeep',
        actions: ['s3:PutObject'],
        resources: [
          store.bucket.arnForObjects(`${APPLICATION_PREFIX}*`),
          // The text version of a message the forwarder cannot send whole (T-1016 section 5).
          store.bucket.arnForObjects(`${TEXT_PREFIX}*`),
        ],
      },
      {
        sid: 'MailSeal',
        actions: ['kms:GenerateDataKey'],
        resources: [store.key.keyArn],
        conditions: { StringEquals: { 'kms:ViaService': `s3.${region}.amazonaws.com` } },
      },
      // Without it S3 answers "denied" for a message that is gone, and the queue would keep on trying.
      { sid: 'MailGoneIsGone', actions: ['s3:ListBucket'], resources: [store.bucket.bucketArn] },
      {
        sid: 'QueueTake',
        actions: ['sqs:ReceiveMessage', 'sqs:DeleteMessage'],
        resources: [store.queue.queueArn],
      },
      {
        sid: 'MailOpen',
        actions: ['kms:Decrypt'],
        resources: [store.key.keyArn],
        conditions: {
          StringEquals: {
            'kms:ViaService': [`s3.${region}.amazonaws.com`, `sqs.${region}.amazonaws.com`],
          },
        },
      },
      {
        sid: 'RdsIamAuth',
        actions: ['rds-db:connect'],
        resources: [
          `arn:aws:rds-db:${region}:${account}:dbuser:${databaseResourceId}/${JOB_MAIL_SORTER_LOGIN}`,
        ],
      },
    ])
      this.taskRole.addToPolicy(new iam.PolicyStatement(statement));
  }

  private grantExecution(props: JobMailSorterAccessProps): void {
    const { account, region } = Stack.of(this);
    for (const statement of [
      { sid: 'ImageLogin', actions: ['ecr:GetAuthorizationToken'], resources: ['*'] },
      {
        sid: 'ImagePull',
        actions: [
          'ecr:BatchCheckLayerAvailability',
          'ecr:GetDownloadUrlForLayer',
          'ecr:BatchGetImage',
        ],
        resources: [`arn:aws:ecr:${region}:${account}:repository/autopilot/workers`],
      },
      {
        sid: 'OwnLogsOnly',
        actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
        resources: [`${this.logGroup.logGroupArn}:*`],
      },
      {
        sid: 'SecretsRead',
        actions: ['secretsmanager:GetSecretValue', 'secretsmanager:DescribeSecret'],
        resources: props.secrets.map((s) => s.secretArn),
      },
      {
        sid: 'SecretsOpen',
        actions: ['kms:Decrypt'],
        resources: [props.secretsKey.keyArn],
        conditions: {
          StringEquals: { 'kms:ViaService': `secretsmanager.${region}.amazonaws.com` },
        },
      },
    ])
      this.executionRole.addToPolicy(new iam.PolicyStatement(statement));
  }

  private network(props: JobMailSorterAccessProps): ec2.SecurityGroup {
    const securityGroup = new ec2.SecurityGroup(this, 'Sg', {
      vpc: props.vpc,
      description: 'Mail service: no ingress',
      allowAllOutbound: false,
    });
    const database = ec2.SecurityGroup.fromSecurityGroupId(
      this,
      'DatabaseSg',
      props.databaseSecurityGroupId,
      // The rule on the database's side stands in this stack, so the platform never depends on it.
      { mutable: true },
    );
    securityGroup.connections.allowTo(database, ec2.Port.tcp(5432), 'Postgres');
    // AWS and the model. A security group cannot name a host; the process has its own list (mail-main.ts).
    securityGroup.addEgressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(443), 'HTTPS egress');
    return securityGroup;
  }
}
