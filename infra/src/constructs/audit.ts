import * as cloudtrail from 'aws-cdk-lib/aws-cloudtrail';
import * as iam from 'aws-cdk-lib/aws-iam';
import type * as kms from 'aws-cdk-lib/aws-kms';
import type * as s3 from 'aws-cdk-lib/aws-s3';
import { Stack } from 'aws-cdk-lib';
import { Construct } from 'constructs';

export interface AuditProps {
  readonly envName: string;
  readonly logArchive: s3.IBucket;
  readonly key: kms.Key;
  /** Buckets holding user data: object-level reads and writes are recorded. */
  readonly dataBuckets: s3.IBucket[];
}

/**
 * Account trail (T-005 S2/S4): multi-region, log-file validation, SSE-KMS,
 * into the Object Lock log archive. Management events are recorded for read
 * and write, which includes every KMS Decrypt / GenerateDataKey call, so key
 * use per role is auditable. S3 data events cover the user-data buckets.
 */
export class Audit extends Construct {
  public readonly trail: cloudtrail.Trail;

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

    this.trail = new cloudtrail.Trail(this, 'Trail', {
      trailName: `autopilot-${props.envName}`,
      bucket: props.logArchive,
      encryptionKey: props.key,
      isMultiRegionTrail: true,
      includeGlobalServiceEvents: true,
      enableFileValidation: true,
      managementEvents: cloudtrail.ReadWriteType.ALL,
    });
    this.trail.addS3EventSelector(
      props.dataBuckets.map((bucket) => ({ bucket })),
      { readWriteType: cloudtrail.ReadWriteType.ALL, includeManagementEvents: false },
    );
  }
}
