import { Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as iam from 'aws-cdk-lib/aws-iam';
import type * as kms from 'aws-cdk-lib/aws-kms';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction, OutputFormat } from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import { Construct } from 'constructs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { taskRoleName } from '../org-guardrails.js';

/** The gate's own login (T-1014 part 2 creates it): two functions, and no table. */
export const JOB_MAIL_GATE_LOGIN = 'autopilot_mail_gate_login';
/** Instances at most, each with one database connection, so a flood cannot use the pool up. */
const JOB_MAIL_GATE_CONCURRENCY = 10;

interface JobMailGateProps {
  readonly envName: string;
  readonly domain: string;
  readonly vpc: ec2.IVpc;
  readonly vpcCidr: string;
  readonly databaseSecurityGroupId: string;
  readonly databaseHost: string;
  readonly databaseResourceId: string;
  readonly logKey: kms.IKey;
  readonly secretsKey: kms.IKey;
  readonly retainData: boolean;
}

const LAMBDA_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../lambda/job-mail-gate',
);

/**
 * The gate (T-1013 section 3.1): SES asks it before a message is stored. It sees the envelope, the
 * checks and the headers, never the body. It has no bucket, no queue, no mail key and no right to
 * send: only its own log, one secret and one database login.
 */
export class JobMailGate extends Construct {
  public readonly fn: lambda.Function;
  public readonly role: iam.Role;
  /** The key behind every address hash. Closed addresses exist only as hashes: it never changes. */
  public readonly addressKey: secretsmanager.Secret;

  constructor(scope: Construct, id: string, props: JobMailGateProps) {
    super(scope, id);
    const { envName } = props;
    const removalPolicy = props.retainData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY;

    this.addressKey = new secretsmanager.Secret(this, 'AddressKey', {
      secretName: `autopilot/${envName}/job-mail-address-key`,
      description: `Autopilot ${envName}: hashes of job mail addresses. Never change or delete (inbound-mail.md)`,
      encryptionKey: props.secretsKey,
      generateSecretString: { passwordLength: 64, excludePunctuation: true },
      removalPolicy,
    });

    const logGroup = new logs.LogGroup(this, 'Logs', {
      retention: logs.RetentionDays.ONE_MONTH,
      encryptionKey: props.logKey,
      removalPolicy,
    });
    // Named like the task roles: the organization policy lets only those log in to the database.
    this.role = new iam.Role(this, 'Role', {
      roleName: taskRoleName(envName, 'mail-gate'),
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
      description: 'Job mail gate: own logs, one secret and a login that may run two functions',
    });
    this.grant(props, logGroup);
    const securityGroup = this.network(props);

    this.fn = new NodejsFunction(this, 'Fn', {
      description: 'T-1014 job mail gate: may this message be stored? Headers only, never the body',
      entry: path.join(LAMBDA_DIR, 'index.ts'),
      runtime: lambda.Runtime.NODEJS_26_X,
      architecture: lambda.Architecture.ARM_64,
      bundling: {
        format: OutputFormat.ESM,
        target: 'node26',
        // Everything goes in, so that a runtime update never changes the versions we tested.
        externalModules: ['pg-native'],
        banner:
          "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
      },
      memorySize: 512,
      // Longer than the time the gate gives its first message; SES waits for 30 seconds.
      timeout: Duration.seconds(20),
      reservedConcurrentExecutions: JOB_MAIL_GATE_CONCURRENCY,
      role: this.role,
      vpc: props.vpc,
      vpcSubnets: { subnetGroupName: 'app' },
      securityGroups: [securityGroup],
      logGroup,
      retryAttempts: 0,
      environment: {
        JOB_MAIL_DOMAIN: props.domain,
        ADDRESS_KEY_SECRET_ID: this.addressKey.secretName,
        DB_HOST: props.databaseHost,
        DB_USER: JOB_MAIL_GATE_LOGIN,
      },
    });
  }

  private grant(props: JobMailGateProps, logGroup: logs.ILogGroup): void {
    const { region, account } = Stack.of(this);
    for (const statement of [
      {
        sid: 'OwnLogsOnly',
        actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
        resources: [logGroup.logGroupArn, `${logGroup.logGroupArn}:*`],
      },
      {
        sid: 'VpcAttach',
        actions: [
          'ec2:CreateNetworkInterface',
          'ec2:DescribeNetworkInterfaces',
          'ec2:DeleteNetworkInterface',
          'ec2:AssignPrivateIpAddresses',
          'ec2:UnassignPrivateIpAddresses',
        ],
        // ENI actions do not support resource-level permissions for create/describe.
        resources: ['*'],
        conditions: { StringEquals: { 'aws:RequestedRegion': region } },
      },
      {
        sid: 'GateDatabaseLogin',
        actions: ['rds-db:connect'],
        resources: [
          `arn:aws:rds-db:${region}:${account}:dbuser:${props.databaseResourceId}/${JOB_MAIL_GATE_LOGIN}`,
        ],
      },
      {
        sid: 'AddressKeyRead',
        actions: ['secretsmanager:GetSecretValue'],
        resources: [this.addressKey.secretArn],
      },
      {
        sid: 'AddressKeyOpen',
        actions: ['kms:Decrypt'],
        resources: [props.secretsKey.keyArn],
        conditions: {
          StringEquals: { 'kms:ViaService': `secretsmanager.${region}.amazonaws.com` },
        },
      },
    ])
      this.role.addToPolicy(new iam.PolicyStatement(statement));
  }

  private network(props: JobMailGateProps): ec2.SecurityGroup {
    const securityGroup = new ec2.SecurityGroup(this, 'Sg', {
      vpc: props.vpc,
      description: 'Job mail gate: no ingress; Postgres and the VPC endpoints only',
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
    securityGroup.addEgressRule(
      ec2.Peer.ipv4(props.vpcCidr),
      ec2.Port.tcp(443),
      'Secrets Manager through its VPC endpoint',
    );
    return securityGroup;
  }
}
