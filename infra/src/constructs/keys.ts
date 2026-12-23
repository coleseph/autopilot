import { Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import { Construct } from 'constructs';

export interface KeysProps {
  readonly envName: string;
  readonly retainData: boolean;
}

/**
 * One customer-managed key per data class so a grant on one never opens
 * another (doc 05 §3). All rotate yearly. Per-user envelope keys (T-104) are
 * wrapped by `data`.
 */
export class Keys extends Construct {
  /** RDS storage, snapshots, Performance Insights; wraps per-user DEKs. */
  public readonly data: kms.Key;
  /** S3 objects: resumes, snapshots, traces, practice audio. */
  public readonly objects: kms.Key;
  /** Secrets Manager values. */
  public readonly secrets: kms.Key;
  /** CloudWatch Logs, SNS alarm topics. */
  public readonly telemetry: kms.Key;
  /**
   * Third-party OAuth credentials (Gmail refresh tokens, T-504), used directly by KMS with a
   * per-row encryption context. Separate from the data key so a grant on user DEKs never opens
   * mailbox access (TM-INB-01): the API may only encrypt, the workers may decrypt.
   */
  public readonly credentials: kms.Key;
  /**
   * The shared KV store (ElastiCache Serverless, ADR-0027). Its own key, so the ElastiCache service
   * never appears in the policy or grants of the key that wraps user DEKs (T-709 review).
   */
  public readonly cache: kms.Key;
  /**
   * Web Push subscription secrets (T-717 decision 2, ADR-0026 amendment): the API may only
   * encrypt, the workers may only decrypt, both bound to `purpose=push` plus a per-row context.
   * Separate from the data key so the per-user DEK grant never opens a push secret.
   */
  public readonly notify: kms.Key;

  constructor(scope: Construct, id: string, props: KeysProps) {
    super(scope, id);
    const removalPolicy = props.retainData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY;
    const make = (name: string, description: string): kms.Key =>
      new kms.Key(this, name, {
        alias: `alias/autopilot/${props.envName}/${name.toLowerCase()}`,
        description: `Autopilot ${props.envName}: ${description}`,
        enableKeyRotation: true,
        rotationPeriod: Duration.days(365),
        pendingWindow: Duration.days(30),
        removalPolicy,
      });
    this.data = make('Data', 'database storage and per-user envelope keys');
    this.objects = make('Objects', 'S3 object encryption');
    this.secrets = make('Secrets', 'Secrets Manager values');
    this.telemetry = make('Telemetry', 'CloudWatch Logs and alarm topics');
    this.credentials = make('Credentials', 'third-party OAuth tokens (Gmail)');
    this.cache = make('Cache', 'shared KV store (rate limits, auth state)');
    this.notify = make('Notify', 'web push subscription secrets');

    const { region, account } = Stack.of(this);
    this.telemetry.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'AllowCloudWatchLogs',
        principals: [new iam.ServicePrincipal(`logs.${region}.amazonaws.com`)],
        actions: [
          'kms:Encrypt',
          'kms:Decrypt',
          'kms:ReEncryptFrom',
          'kms:ReEncryptTo',
          'kms:GenerateDataKey',
          'kms:DescribeKey',
        ],
        resources: ['*'],
        conditions: {
          ArnLike: {
            'kms:EncryptionContext:aws:logs:arn': `arn:aws:logs:${region}:${account}:log-group:*`,
          },
        },
      }),
    );
    this.telemetry.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'AllowBudgetsToPublishAlarms',
        principals: [new iam.ServicePrincipal('budgets.amazonaws.com')],
        actions: ['kms:Decrypt', 'kms:GenerateDataKey'],
        resources: ['*'],
        conditions: { StringEquals: { 'aws:SourceAccount': account } },
      }),
    );
    // Without this, CloudWatch alarms cannot publish to the KMS-encrypted alarm topic and fail silently.
    this.telemetry.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'AllowCloudWatchAlarmsToPublish',
        principals: [new iam.ServicePrincipal('cloudwatch.amazonaws.com')],
        actions: ['kms:Decrypt', 'kms:GenerateDataKey'],
        resources: ['*'],
        conditions: {
          StringEquals: { 'aws:SourceAccount': account },
          ArnLike: {
            'aws:SourceArn': `arn:aws:cloudwatch:${region}:${account}:alarm:autopilot-${props.envName}-*`,
          },
        },
      }),
    );
  }
}
