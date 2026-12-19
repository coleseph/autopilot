import { Duration, RemovalPolicy } from 'aws-cdk-lib';
import type * as kms from 'aws-cdk-lib/aws-kms';
import * as s3 from 'aws-cdk-lib/aws-s3';
import { Construct } from 'constructs';
import { RETENTION } from '../config.js';

export interface StorageProps {
  readonly envName: string;
  readonly objectKey: kms.IKey;
  readonly retainData: boolean;
}

/**
 * Buckets by retention class (ADR-0016, ADR-0017). Every bucket blocks public
 * access, enforces TLS, disables ACLs, and is versioned. Expiring buckets also
 * expire noncurrent versions, or versioning would keep "deleted" data forever.
 */
export class Storage extends Construct {
  /** S3 server access logs and ALB access logs (SSE-S3: neither supports SSE-KMS targets). */
  public readonly accessLogs: s3.Bucket;
  /** Resumes, generated documents and submitted-application snapshots; kept until the user deletes them. */
  public readonly documents: s3.Bucket;
  /** Browser traces and screenshots; 30 days. */
  public readonly traces: s3.Bucket;
  /** Interview-practice audio; deleted within 24 hours. */
  public readonly practiceAudio: s3.Bucket;

  constructor(scope: Construct, id: string, props: StorageProps) {
    super(scope, id);
    const removalPolicy = props.retainData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY;
    const common = {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      minimumTLSVersion: 1.2,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      versioned: true,
      removalPolicy,
    } as const;
    const abortUploads: s3.LifecycleRule = {
      id: 'abort-incomplete-uploads',
      abortIncompleteMultipartUploadAfter: Duration.days(1),
    };
    const dropDeleteMarkers: s3.LifecycleRule = {
      id: 'remove-expired-delete-markers',
      expiredObjectDeleteMarker: true,
    };

    this.accessLogs = new s3.Bucket(this, 'AccessLogs', {
      ...common,
      encryption: s3.BucketEncryption.S3_MANAGED,
      lifecycleRules: [
        abortUploads,
        {
          id: 'expire-access-logs',
          expiration: Duration.days(RETENTION.accessLogDays),
          noncurrentVersionExpiration: Duration.days(1),
        },
      ],
    });

    const kmsBucket = (name: string, prefix: string, rules: s3.LifecycleRule[]): s3.Bucket =>
      new s3.Bucket(this, name, {
        ...common,
        encryption: s3.BucketEncryption.KMS,
        encryptionKey: props.objectKey,
        bucketKeyEnabled: true,
        serverAccessLogsBucket: this.accessLogs,
        serverAccessLogsPrefix: `${prefix}/`,
        lifecycleRules: [abortUploads, dropDeleteMarkers, ...rules],
      });

    // Deleted documents linger only as noncurrent versions, gone well inside
    // the 30-day deletion promise; crypto-shredding (T-104) covers backups.
    this.documents = kmsBucket('Documents', 'documents', [
      { id: 'expire-deleted-versions', noncurrentVersionExpiration: Duration.days(14) },
    ]);
    this.traces = kmsBucket('Traces', 'traces', [
      {
        id: 'expire-traces',
        expiration: Duration.days(RETENTION.traceDays),
        noncurrentVersionExpiration: Duration.days(1),
      },
    ]);
    this.practiceAudio = kmsBucket('PracticeAudio', 'practice-audio', [
      {
        id: 'expire-practice-audio',
        expiration: Duration.days(RETENTION.practiceAudioDays),
        noncurrentVersionExpiration: Duration.days(1),
      },
    ]);
  }
}
