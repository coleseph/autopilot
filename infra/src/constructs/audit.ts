import * as cloudtrail from 'aws-cdk-lib/aws-cloudtrail';
import * as iam from 'aws-cdk-lib/aws-iam';
import type * as kms from 'aws-cdk-lib/aws-kms';
import * as logs from 'aws-cdk-lib/aws-logs';
import type * as s3 from 'aws-cdk-lib/aws-s3';
import { RemovalPolicy, Stack } from 'aws-cdk-lib';
import { Construct } from 'constructs';

export interface AuditProps {
  readonly envName: string;
  readonly logArchive: s3.IBucket;
  readonly key: kms.Key;
  /** Buckets holding user data: object-level reads and writes are recorded. */
  readonly dataBuckets: s3.IBucket[];
  /** Keep the trail's CloudWatch Logs copy on stack deletion (prod). */
  readonly retainData: boolean;
}

/** Days the trail's CloudWatch Logs copy is kept; the S3 archive under Object Lock is the record. */
export const TRAIL_LOG_DAYS = logs.RetentionDays.ONE_MONTH;

/**
 * Account trail (T-005 S2/S4): multi-region, log-file validation, SSE-KMS,
 * into the Object Lock log archive. Management events are recorded for read
 * and write, which includes every KMS Decrypt / GenerateDataKey call, so key
 * use per role is auditable. S3 data events cover the user-data buckets.
 */
export class Audit extends Construct {
  public readonly trail: cloudtrail.Trail;
  /**
   * The trail delivered to CloudWatch Logs too, so security metric filters can page on API use
   * (T-510 7a: kms:Decrypt of user DEKs by the workers role).
   */
  public readonly trailLogGroup: logs.LogGroup;

  constructor(scope: Construct, id: string, props: AuditProps) {
    super(scope, id);
    const { account, region } = Stack.of(this);
    const trailArn = `arn:aws:cloudtrail:${region}:${account}:trail/autopilot-${props.envName}`;

    props.key.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'AllowCloudTrailEncrypt',
        principals: [new iam.ServicePrincipal('cloudtrail.amazonaws.com')],
        actions: ['kms:GenerateDataKey', 'kms:DescribeKey'],
        resources: ['*'],
        conditions: {
          StringEquals: { 'aws:SourceArn': trailArn },
          StringLike: {
            'kms:EncryptionContext:aws:cloudtrail:arn': `arn:aws:cloudtrail:*:${account}:trail/*`,
          },
        },
      }),
    );

    this.trailLogGroup = new logs.LogGroup(this, 'TrailLogs', {
      retention: TRAIL_LOG_DAYS,
      encryptionKey: props.key,
      removalPolicy: props.retainData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
    });
    this.trail = new cloudtrail.Trail(this, 'Trail', {
      trailName: `autopilot-${props.envName}`,
      bucket: props.logArchive,
      encryptionKey: props.key,
      isMultiRegionTrail: true,
      includeGlobalServiceEvents: true,
      enableFileValidation: true,
      managementEvents: cloudtrail.ReadWriteType.ALL,
      sendToCloudWatchLogs: true,
      cloudWatchLogGroup: this.trailLogGroup,
    });
    this.trail.addS3EventSelector(
      props.dataBuckets.map((bucket) => ({ bucket })),
      { readWriteType: cloudtrail.ReadWriteType.ALL, includeManagementEvents: false },
    );
  }
}
