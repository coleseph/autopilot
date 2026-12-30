import { Duration, RemovalPolicy } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import type * as kms from 'aws-cdk-lib/aws-kms';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as rds from 'aws-cdk-lib/aws-rds';
import { Construct } from 'constructs';
import type { EnvConfig } from '../config.js';

export interface DatabaseProps {
  readonly config: EnvConfig;
  readonly vpc: ec2.IVpc;
  readonly storageKey: kms.IKey;
  readonly secretKey: kms.IKey;
}

/** Parameter group settings. */
const PARAMETERS = {
  'rds.force_ssl': '1',
  ssl_min_protocol_version: 'TLSv1.2',
  log_statement: 'ddl',
  log_min_duration_statement: '1000',
  log_parameter_max_length: '0',
  log_parameter_max_length_on_error: '0',
  log_error_verbosity: 'terse',
  'pgaudit.log': 'ddl,role',
  shared_preload_libraries: 'pg_stat_statements,pgaudit',
};

/**
 * Logs keep no values (infra/test/db-log-values.test.ts): the parameter group sets
 * log_parameter_max_length(_on_error) to 0 and log_error_verbosity to terse, because the three-month
 * CloudWatch logs would otherwise hold bound values and the value behind a unique-rule error.
 * RDS Postgres 16 in isolated subnets. TLS is forced by parameter, storage and
 * Performance Insights are KMS-encrypted, automated backups give PITR, and the
 * master password lives in Secrets Manager with 30-day rotation. pgvector is
 * enabled by migration (T-101), not here.
 */
export class Database extends Construct {
  public readonly instance: rds.DatabaseInstance;
  public readonly securityGroup: ec2.SecurityGroup;

  constructor(scope: Construct, id: string, props: DatabaseProps) {
    super(scope, id);
    const { config, vpc } = props;
    const engine = rds.DatabaseInstanceEngine.postgres({
      version: rds.PostgresEngineVersion.VER_16,
    });

    this.securityGroup = new ec2.SecurityGroup(this, 'Sg', {
      vpc,
      description: 'Postgres: ingress only from app security groups',
      allowAllOutbound: false,
    });

    const parameterGroup = new rds.ParameterGroup(this, 'Params', {
      engine,
      description: 'Autopilot Postgres: TLS required, statement logging for DDL',
      parameters: PARAMETERS,
    });

    this.instance = new rds.DatabaseInstance(this, 'Postgres', {
      engine,
      instanceType: new ec2.InstanceType(config.db.instanceClass),
      vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
      securityGroups: [this.securityGroup],
      multiAz: config.db.multiAz,
      allocatedStorage: config.db.allocatedStorageGiB,
      maxAllocatedStorage: config.db.maxAllocatedStorageGiB,
      storageType: rds.StorageType.GP3,
      storageEncrypted: true,
      storageEncryptionKey: props.storageKey,
      credentials: rds.Credentials.fromGeneratedSecret('autopilot_admin', {
        encryptionKey: props.secretKey,
      }),
      databaseName: 'autopilot',
      parameterGroup,
      iamAuthentication: true,
      backupRetention: Duration.days(config.db.backupRetentionDays),
      copyTagsToSnapshot: true,
      deleteAutomatedBackups: false,
      deletionProtection: config.db.deletionProtection,
      autoMinorVersionUpgrade: true,
      publiclyAccessible: false,
      enablePerformanceInsights: true,
      performanceInsightEncryptionKey: props.storageKey,
      monitoringInterval: Duration.seconds(60),
      cloudwatchLogsExports: ['postgresql', 'upgrade'],
      cloudwatchLogsRetention: logs.RetentionDays.THREE_MONTHS,
      caCertificate: rds.CaCertificate.RDS_CA_RSA2048_G1,
      removalPolicy: config.retainData ? RemovalPolicy.RETAIN : RemovalPolicy.SNAPSHOT,
    });

    this.instance.addRotationSingleUser({
      automaticallyAfter: Duration.days(30),
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
    });
  }

  /** Allow one app security group to reach Postgres on 5432 (and nothing else). */
  public allowFrom(peer: ec2.ISecurityGroup, description: string): void {
    this.securityGroup.addIngressRule(peer, ec2.Port.tcp(5432), description);
  }
}
