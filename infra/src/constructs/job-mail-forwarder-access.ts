import { RemovalPolicy, Stack } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as iam from 'aws-cdk-lib/aws-iam';
import type * as kms from 'aws-cdk-lib/aws-kms';
import * as logs from 'aws-cdk-lib/aws-logs';
import { Construct } from 'constructs';
import { taskRoleName } from '../org-guardrails.js';
import { type JobMailForward, sendingHost } from './job-mail-forward.js';
import { APPLICATION_PREFIX, TEXT_PREFIX, type JobMailStore } from './job-mail-store.js';

/** The forwarder's own login (migration t1016_forwarder_role). */
export const JOB_MAIL_FORWARDER_LOGIN = 'autopilot_forward_login';
/** The name the key alarm spares (job-mail-stack.ts JOB_MAIL_READERS). */
export const FORWARDER_SERVICE = 'mail-forwarder';
/** What the forwarder writes as, and the address nobody answers (design section 9). */
export const forwardFrom = (domain: string): string => `replies@${sendingHost(domain)}`;
export const bounceFrom = (domain: string): string => `mailer-daemon@${sendingHost(domain)}`;

interface JobMailForwarderAccessProps {
  readonly envName: string;
  readonly domain: string;
  readonly vpc: ec2.IVpc;
  readonly store: JobMailStore;
  readonly forward: JobMailForward;
  readonly databaseSecurityGroupId: string;
  readonly databaseResourceId: string;
  readonly logKey: kms.IKey;
  readonly secretsKey: kms.IKey;
  readonly retainData: boolean;
}

/**
 * What the forwarder may do (T-1016 section 9): open and delete received mail in the one bucket and
 * read SES's word on each forward from its queue, log in as its own login, and send from
 * `replies@fwd.<mail domain>` through its own configuration set and tenant. It cannot write to the
 * bucket. It holds no model key, no user key and no right on the notification identity. The service
 * itself stands in the services stack, with the image of the deploy.
 */
export class JobMailForwarderAccess extends Construct {
  public readonly taskRole: iam.Role;
  public readonly executionRole: iam.Role;
  public readonly securityGroup: ec2.SecurityGroup;
  public readonly logGroup: logs.LogGroup;

  constructor(scope: Construct, id: string, props: JobMailForwarderAccessProps) {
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
      roleName: taskRoleName(props.envName, FORWARDER_SERVICE),
      assumedBy,
      description:
        'Mail forwarder: reads received mail and sends copies to the person; cannot write the bucket',
    });
    this.executionRole = new iam.Role(this, 'ExecutionRole', {
      assumedBy,
      description: 'ECS task execution (mail forwarder): image pull, logs, the trip key',
    });
    this.grantTask(props);
    this.grantExecution(props);
    this.securityGroup = this.network(props);
  }

  private grantTask(props: JobMailForwarderAccessProps): void {
    const { account, region } = Stack.of(this);
    const { store, forward, domain, databaseResourceId, envName } = props;
    const host = sendingHost(domain);
    const identity = `arn:aws:ses:${region}:${account}:identity/${host}`;
    for (const statement of [
      // Read and delete only: the sorter writes, the forwarder never does.
      {
        sid: 'MailTake',
        actions: ['s3:GetObject', 's3:DeleteObject'],
        resources: [
          store.bucket.arnForObjects(`${APPLICATION_PREFIX}*`),
          store.bucket.arnForObjects(`${TEXT_PREFIX}*`),
        ],
      },
      { sid: 'MailGoneIsGone', actions: ['s3:ListBucket'], resources: [store.bucket.bucketArn] },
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
        sid: 'EventsTake',
        actions: ['sqs:ReceiveMessage', 'sqs:DeleteMessage'],
        resources: [forward.queue.queueArn],
      },
      {
        sid: 'SendForwards',
        actions: ['ses:SendEmail'],
        resources: [
          identity,
          `arn:aws:ses:${region}:${account}:configuration-set/${forward.configurationSet.configurationSetName}`,
          `arn:aws:ses:${region}:${account}:tenant/autopilot-${envName}-job-mail-forward`,
        ],
        conditions: { StringEquals: { 'ses:FromAddress': forwardFrom(domain) } },
      },
      {
        sid: 'SendBounces',
        actions: ['ses:SendBounce'],
        resources: [identity],
        conditions: { StringEquals: { 'ses:FromAddress': bounceFrom(domain) } },
      },
      {
        sid: 'RdsIamAuth',
        actions: ['rds-db:connect'],
        resources: [
          `arn:aws:rds-db:${region}:${account}:dbuser:${databaseResourceId}/${JOB_MAIL_FORWARDER_LOGIN}`,
        ],
      },
    ])
      this.taskRole.addToPolicy(new iam.PolicyStatement(statement));
  }

  private grantExecution(props: JobMailForwarderAccessProps): void {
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
        resources: [props.forward.tripKey.secretArn],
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

  private network(props: JobMailForwarderAccessProps): ec2.SecurityGroup {
    const securityGroup = new ec2.SecurityGroup(this, 'Sg', {
      vpc: props.vpc,
      description: 'Mail forwarder: no ingress',
      allowAllOutbound: false,
    });
    const database = ec2.SecurityGroup.fromSecurityGroupId(
      this,
      'DatabaseSg',
      props.databaseSecurityGroupId,
      { mutable: true },
    );
    securityGroup.connections.allowTo(database, ec2.Port.tcp(5432), 'Postgres');
    // AWS only (S3, SQS, SES). The process has its own list of hosts (forward-main.ts).
    securityGroup.addEgressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(443), 'HTTPS egress');
    return securityGroup;
  }
}
