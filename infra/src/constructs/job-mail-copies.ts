import { Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as s3 from 'aws-cdk-lib/aws-s3';
import type * as sns from 'aws-cdk-lib/aws-sns';
import type * as logs from 'aws-cdk-lib/aws-logs';
import { Construct } from 'constructs';
import { taskRoleName } from '../org-guardrails.js';
import { KeyUseAlarm } from './key-use-alarm.js';

/** The backstop of the bucket, in days: the app checks the 7 days itself (Security on T-1015). */
export const COPY_BACKSTOP_DAYS = 8;
/** Opens by the API in an hour before the operators hear of it: a person reads few messages. */
const API_DECRYPTS_PER_HOUR = 500;

interface JobMailCopiesProps {
  readonly envName: string;
  readonly alarmTopic: sns.ITopic;
  readonly trailLogGroup: logs.ILogGroup;
  readonly retainData: boolean;
}

/**
 * The 7-day readable copy of employers' replies (T-1013 section 5, Security's ruling on T-1015): a
 * bucket and a key of their own, apart from the raw mail and its key. The sorter writes and deletes
 * copies and makes each message's data key, and can open neither. The API opens a copy for its owner,
 * and has no right on the mail bucket or the job mail key. Its policy is attached from the job mail
 * stack because the platform stack must not depend on it.
 */
export class JobMailCopies extends Construct {
  public readonly key: kms.Key;
  public readonly bucket: s3.Bucket;
  /** The API's read right; attach it to the API's task role. */
  public readonly apiPolicy: iam.ManagedPolicy;
  /** The sorter's write right; attach it to the mail service's task role. */
  public readonly sorterPolicy: iam.ManagedPolicy;

  constructor(scope: Construct, id: string, props: JobMailCopiesProps) {
    super(scope, id);
    const { envName } = props;
    const { region } = Stack.of(this);
    const removalPolicy = props.retainData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY;
    this.key = new kms.Key(this, 'Key', {
      alias: `alias/autopilot/${envName}/job-mail-copy`,
      description: `Autopilot ${envName}: readable copies of employers' replies (bucket and per-message data keys)`,
      enableKeyRotation: true,
      rotationPeriod: Duration.days(365),
      pendingWindow: Duration.days(30),
      removalPolicy,
    });
    // Same settings as the mail bucket: no versions, no lock, no access log; deleted has to mean gone.
    this.bucket = new s3.Bucket(this, 'Bucket', {
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: this.key,
      bucketKeyEnabled: false,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      minimumTLSVersion: 1.2,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      versioned: false,
      removalPolicy,
      lifecycleRules: [
        { id: 'backstop', expiration: Duration.days(COPY_BACKSTOP_DAYS) },
        { id: 'abort-uploads', abortIncompleteMultipartUploadAfter: Duration.days(1) },
      ],
    });
    const viaS3 = { StringEquals: { 'kms:ViaService': `s3.${region}.amazonaws.com` } };
    // The sorter: put and delete, a data key once for the message and once through S3. No Get, no Decrypt.
    this.sorterPolicy = new iam.ManagedPolicy(this, 'SorterPolicy', {
      description: 'Mail service: write and delete readable copies; cannot read or open one',
      statements: [
        new iam.PolicyStatement({
          sid: 'CopyWrite',
          actions: ['s3:PutObject', 's3:DeleteObject'],
          resources: [this.bucket.arnForObjects('*')],
        }),
        new iam.PolicyStatement({
          sid: 'CopyMakeKey',
          actions: ['kms:GenerateDataKey'],
          resources: [this.key.keyArn],
          conditions: {
            StringEquals: {
              'kms:EncryptionContext:purpose': 'job_mail_copy',
            },
          },
        }),
        new iam.PolicyStatement({
          sid: 'CopySealViaS3',
          actions: ['kms:GenerateDataKey'],
          resources: [this.key.keyArn],
          conditions: viaS3,
        }),
      ],
    });
    // The API: read, and open the message's key for its context. Nothing on the mail bucket or its key.
    this.apiPolicy = new iam.ManagedPolicy(this, 'ApiPolicy', {
      description: 'API: read a readable copy and open its key; nothing else',
      statements: [
        new iam.PolicyStatement({
          sid: 'CopyRead',
          actions: ['s3:GetObject'],
          resources: [this.bucket.arnForObjects('*')],
        }),
        new iam.PolicyStatement({
          sid: 'CopyOpenKey',
          actions: ['kms:Decrypt'],
          resources: [this.key.keyArn],
          conditions: {
            StringEquals: {
              'kms:EncryptionContext:purpose': 'job_mail_copy',
            },
          },
        }),
        new iam.PolicyStatement({
          sid: 'CopyOpenViaS3',
          actions: ['kms:Decrypt'],
          resources: [this.key.keyArn],
          conditions: viaS3,
        }),
      ],
    });
    this.alarms(props);
  }

  private alarms({ envName, alarmTopic, trailLogGroup }: JobMailCopiesProps): void {
    const roles = new Map<string, iam.IRole>();
    const role = (service: string): iam.IRole => {
      const known = roles.get(service);
      if (known !== undefined) return known;
      const made = iam.Role.fromRoleName(this, `Role-${service}`, taskRoleName(envName, service));
      roles.set(service, made);
      return made;
    };
    new KeyUseAlarm(this, 'DecryptByOther', {
      envName,
      trailLogGroup,
      dataKey: this.key,
      topic: alarmTopic,
      name: 'JobMailCopyKeyOpenedByOther',
      threshold: 1,
      exceptRole: role('api'),
      exceptAwsServices: true,
      eventNames: ['Decrypt'],
      description:
        'Page: something other than the API opened the readable-copy key. Follow docs/runbooks/inbound-mail.md.',
    });
    new KeyUseAlarm(this, 'MadeByOther', {
      envName,
      trailLogGroup,
      dataKey: this.key,
      topic: alarmTopic,
      name: 'JobMailCopyKeyMadeByOther',
      threshold: 1,
      exceptRole: role('mail-workers'),
      exceptAwsServices: true,
      eventNames: ['GenerateDataKey'],
      description:
        'Page: something other than the mail service made a key under the readable-copy key. Follow docs/runbooks/inbound-mail.md.',
    });
    new KeyUseAlarm(this, 'ManyOpens', {
      envName,
      trailLogGroup,
      dataKey: this.key,
      topic: alarmTopic,
      name: 'JobMailCopyKeyManyOpens',
      threshold: API_DECRYPTS_PER_HOUR,
      role: role('api'),
      eventNames: ['Decrypt'],
      description:
        'Page: the API opened an unusual number of readable copies in an hour. Follow docs/runbooks/inbound-mail.md.',
    });
  }
}
