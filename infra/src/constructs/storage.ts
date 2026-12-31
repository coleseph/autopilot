import { Aws, Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import type * as kms from 'aws-cdk-lib/aws-kms';
import * as s3 from 'aws-cdk-lib/aws-s3';
import { Construct } from 'constructs';
import { RETENTION, type EnvConfig } from '../config.js';
import { mobileSymbolsBucketName, mobileSymbolsUploadRoleName } from '../names.js';

/** Tag on every practice-audio object (T-602 design section 3); the lifecycle rules key on it. */
export const AUDIO_RETENTION_TAG = { key: 'retention', value: '24h' } as const;
/** Where Transcribe writes job output in the clean bucket (`stt/<uuid>.json`, packages/speech). */
export const STT_OUTPUT_PREFIX = 'stt/';
/** Files of visitors without an account (T-863), `guests/<guest id>/<file id>`. */
export const GUEST_OBJECT_PREFIX = 'guests/';
/** T-969: the files of the copies employers receive, in the documents bucket only. */
export const SHARED_OBJECT_PREFIX = 'shared/';
/** Practice audio keys in both T-109 buckets (packages/speech, apps/workers practice). */
export const AUDIO_OBJECTS = 'users/*/audio/*';
/**
 * Top-level prefixes followed by a user id that hold that user's objects; mirrors
 * USER_OBJECT_PREFIXES in apps/workers/src/privacy/deletion.ts (account deletion erases them all).
 */
export const USER_OBJECT_PREFIXES = [
  'users/',
  'exports/',
  'exports-tmp/',
  'traces/',
  'audio/',
  // T-716: infected copies kept for review live at review/users/<id>/…; deleting an account erases them.
  'review/users/',
] as const;

export interface StorageProps {
  readonly envName: string;
  readonly logLock: EnvConfig['logLock'];
  readonly objectKey: kms.IKey;
  readonly logKey: kms.IKey;
  /** The audit export key (CO-20): encrypts the Object Lock audit bucket only. */
  readonly auditKey: kms.IKey;
  readonly retainData: boolean;
}

/**
 * Buckets by retention class (ADR-0016, ADR-0017). Every bucket blocks public
 * access, enforces TLS, disables ACLs, and is versioned. Expiring buckets also
 * expire noncurrent versions, or versioning would keep "deleted" data forever.
 */
export class Storage extends Construct {
  /** S3 server access logs (SSE-S3; a server-access-log target cannot use SSE-KMS or default Object Lock). */
  public readonly accessLogs: s3.Bucket;
  /** ALB access logs: SSE-S3 (ALB cannot write SSE-KMS) with Object Lock. */
  public readonly albLogs: s3.Bucket;
  /** CloudTrail: SSE-KMS with Object Lock (see Audit). */
  public readonly logArchive: s3.Bucket;
  /**
   * Resumes, generated documents and submitted-application snapshots; kept until the user deletes
   * them. This is T-109's `clean` bucket: scanned uploads land here. Practice audio
   * (`users/<u>/audio/<f>`, tagged `retention=24h`) and Transcribe output (`stt/`) also pass
   * through it and expire within a day (T-602).
   */
  public readonly documents: s3.Bucket;
  /**
   * T-109's `quarantine` bucket: every upload lands here first, through a 5-minute signed PUT, and
   * waits for the malware scan. An infected file stays here for review and is never served. Audio
   * uploads carry `retention=24h` and expire within a day (T-602).
   */
  public readonly quarantine: s3.Bucket;
  /** Browser traces and screenshots; 30 days. */
  public readonly traces: s3.Bucket;
  /** Interview-practice audio; deleted within 24 hours. */
  public readonly practiceAudio: s3.Bucket;
  /**
   * Deletion ledger (T-210 3.5): one write-once object per completed account deletion (ids and
   * time only, S1), Object Lock for longer than any backup, so a database restore cannot undo a
   * deletion. Workers may only put; the restore operator may only list and read.
   */
  public readonly deletionLedger: s3.Bucket;
  /**
   * Audit export (CO-20, TM-OBS-02): gzip JSONL copies of audit_events and staff_audit_events with
   * user ids replaced by pseudonyms, chained by SHA-256, under Object Lock for the table's own
   * retention (compliance in prod). Workers may only put under `audit/` and `staff-audit/`; nobody
   * may bypass governance retention; the MFA verifier role may list and read.
   */
  public readonly auditExport: s3.Bucket;
  /**
   * T-936 D7: the phone app's symbols (Hermes source maps, iOS dSYMs, Android R8 mappings) by build
   * id. Private: the repository is public, so symbols leave CI only as a 1-day artifact verified
   * against the build attestation. Only the release upload role may put under `symbols/`; no
   * application role may read it; operators read it
   * through SSO to symbolicate a crash (`pnpm mobile:symbolicate`). Kept 400 days.
   */
  public readonly mobileSymbols: s3.Bucket;
  /** Assumed by a human (MFA required) to verify the audit export chain: list, read, decrypt only. */
  public readonly auditVerifier: iam.Role;
  /**
   * Launch-gate evidence (T-510 3.3): provider assurance reports, pen-test reports and drill
   * notes. Confidential, so never in git. No application role may read or write it; operators
   * reach it through SSO. Versioned, no expiry: it is the audit record.
   */
  public readonly compliance: s3.Bucket;
  /**
   * Assumed by a human operator (MFA required) during a database restore to read the deletion
   * ledger (docs/runbooks/restore.md). List and read only; it can never write or delete entries.
   */
  public readonly restoreOperator: iam.Role;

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

    // Log integrity (T-005 S4, TM-OBS-02): locked buckets, so nobody (app
    // roles included) can delete or overwrite a log version before it ages out.
    const lock = props.logLock;
    const objectLockDefaultRetention =
      lock.mode === 'compliance'
        ? s3.ObjectLockRetention.compliance(Duration.days(lock.days))
        : s3.ObjectLockRetention.governance(Duration.days(lock.days));
    const lockedExpiry: s3.LifecycleRule = {
      id: 'expire-after-lock',
      expiration: Duration.days(lock.days + 1),
      noncurrentVersionExpiration: Duration.days(lock.days + 1),
    };
    this.albLogs = new s3.Bucket(this, 'AlbLogs', {
      ...common,
      encryption: s3.BucketEncryption.S3_MANAGED,
      objectLockDefaultRetention,
      serverAccessLogsBucket: this.accessLogs,
      serverAccessLogsPrefix: 'alb-logs/',
      lifecycleRules: [abortUploads, lockedExpiry],
    });
    this.logArchive = new s3.Bucket(this, 'LogArchive', {
      ...common,
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: props.logKey,
      bucketKeyEnabled: true,
      objectLockDefaultRetention,
      serverAccessLogsBucket: this.accessLogs,
      serverAccessLogsPrefix: 'log-archive/',
      lifecycleRules: [abortUploads, lockedExpiry],
    });

    const ledgerLock =
      lock.mode === 'compliance'
        ? s3.ObjectLockRetention.compliance(Duration.days(RETENTION.deletionLedgerDays))
        : s3.ObjectLockRetention.governance(Duration.days(RETENTION.deletionLedgerDays));
    this.deletionLedger = new s3.Bucket(this, 'DeletionLedger', {
      ...common,
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: props.objectKey,
      bucketKeyEnabled: true,
      objectLockDefaultRetention: ledgerLock,
      serverAccessLogsBucket: this.accessLogs,
      serverAccessLogsPrefix: 'deletion-ledger/',
      lifecycleRules: [
        abortUploads,
        {
          id: 'expire-after-lock',
          expiration: Duration.days(RETENTION.deletionLedgerDays + 1),
          noncurrentVersionExpiration: Duration.days(RETENTION.deletionLedgerDays + 1),
        },
      ],
    });

    const auditLock =
      lock.mode === 'compliance'
        ? s3.ObjectLockRetention.compliance(Duration.days(RETENTION.auditExportDays))
        : s3.ObjectLockRetention.governance(Duration.days(RETENTION.auditExportDays));
    this.auditExport = new s3.Bucket(this, 'AuditExport', {
      ...common,
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: props.auditKey,
      bucketKeyEnabled: true,
      objectLockDefaultRetention: auditLock,
      serverAccessLogsBucket: this.accessLogs,
      serverAccessLogsPrefix: 'audit-export/',
      lifecycleRules: [
        abortUploads,
        {
          id: 'expire-after-lock',
          expiration: Duration.days(RETENTION.auditExportDays + 1),
          noncurrentVersionExpiration: Duration.days(RETENTION.auditExportDays + 1),
        },
      ],
    });
    // Nobody may shorten a governance lock, and nothing but an export object may be written.
    this.auditExport.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'DenyBypassRetention',
        effect: iam.Effect.DENY,
        principals: [new iam.AnyPrincipal()],
        actions: ['s3:BypassGovernanceRetention', 's3:PutObjectRetention', 's3:PutObjectLegalHold'],
        resources: [this.auditExport.arnForObjects('*')],
      }),
    );
    this.auditExport.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'DenyWritesOutsideExportPrefixes',
        effect: iam.Effect.DENY,
        principals: [new iam.AnyPrincipal()],
        actions: ['s3:PutObject'],
        notResources: [
          this.auditExport.arnForObjects('audit/*'),
          this.auditExport.arnForObjects('staff-audit/*'),
        ],
      }),
    );
    this.auditExport.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'DenyPutWithoutAuditKey',
        effect: iam.Effect.DENY,
        principals: [new iam.AnyPrincipal()],
        actions: ['s3:PutObject'],
        resources: [this.auditExport.arnForObjects('*')],
        conditions: {
          StringNotEquals: {
            's3:x-amz-server-side-encryption': 'aws:kms',
          },
        },
      }),
    );
    this.auditExport.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'DenyPutWithOtherKey',
        effect: iam.Effect.DENY,
        principals: [new iam.AnyPrincipal()],
        actions: ['s3:PutObject'],
        resources: [this.auditExport.arnForObjects('*')],
        conditions: {
          StringNotEqualsIfExists: {
            's3:x-amz-server-side-encryption-aws-kms-key-id': props.auditKey.keyArn,
          },
        },
      }),
    );
    this.auditVerifier = new iam.Role(this, 'AuditVerifierRole', {
      description:
        'Audit export verification: list, read and decrypt the Object Lock audit bucket. MFA required.',
      assumedBy: new iam.AccountPrincipal(Stack.of(this).account).withConditions({
        Bool: { 'aws:MultiFactorAuthPresent': 'true' },
      }),
      maxSessionDuration: Duration.hours(1),
    });
    this.auditVerifier.addToPolicy(
      new iam.PolicyStatement({
        sid: 'AuditExportList',
        actions: ['s3:ListBucket', 's3:ListBucketVersions'],
        resources: [this.auditExport.bucketArn],
      }),
    );
    this.auditVerifier.addToPolicy(
      new iam.PolicyStatement({
        sid: 'AuditExportGet',
        actions: ['s3:GetObject', 's3:GetObjectVersion'],
        resources: [this.auditExport.arnForObjects('*')],
      }),
    );
    this.auditVerifier.addToPolicy(
      new iam.PolicyStatement({
        sid: 'AuditExportDecrypt',
        actions: ['kms:Decrypt'],
        resources: [props.auditKey.keyArn],
        conditions: {
          StringEquals: {
            'kms:ViaService': `s3.${Stack.of(this).region}.amazonaws.com`,
            'kms:EncryptionContext:aws:s3:arn': this.auditExport.bucketArn,
          },
        },
      }),
    );

    this.restoreOperator = new iam.Role(this, 'RestoreOperatorRole', {
      description: 'Restore runbook: read the deletion ledger, delete visitor files. MFA required.',
      assumedBy: new iam.AccountPrincipal(Stack.of(this).account).withConditions({
        Bool: { 'aws:MultiFactorAuthPresent': 'true' },
      }),
      maxSessionDuration: Duration.hours(1),
    });
    this.restoreOperator.addToPolicy(
      new iam.PolicyStatement({
        sid: 'DeletionLedgerList',
        actions: ['s3:ListBucket'],
        resources: [this.deletionLedger.bucketArn],
        conditions: { StringLike: { 's3:prefix': ['deletion-ledger/*'] } },
      }),
    );
    this.restoreOperator.addToPolicy(
      new iam.PolicyStatement({
        sid: 'DeletionLedgerGet',
        actions: ['s3:GetObject'],
        resources: [this.deletionLedger.arnForObjects('deletion-ledger/*')],
      }),
    );
    this.restoreOperator.addToPolicy(
      new iam.PolicyStatement({
        sid: 'DeletionLedgerDecrypt',
        actions: ['kms:Decrypt'],
        resources: [props.objectKey.keyArn],
        conditions: {
          StringEquals: {
            'kms:ViaService': `s3.${Stack.of(this).region}.amazonaws.com`,
            'kms:EncryptionContext:aws:s3:arn': this.deletionLedger.bucketArn,
          },
        },
      }),
    );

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
    // T-602: practice audio and its Transcribe output never outlive a day (S2). The sweeper deletes
    // within 24 h; these rules are the backstop (S3 expires on day boundaries, so up to ~48 h).
    const audioTagRule: s3.LifecycleRule = {
      id: 'expire-practice-audio-24h',
      tagFilters: { [AUDIO_RETENTION_TAG.key]: AUDIO_RETENTION_TAG.value },
      expiration: Duration.days(1),
      noncurrentVersionExpiration: Duration.days(1),
    };
    // T-863 backstop: the sweep deletes a visitor's file about 24 hours after their last action; this
    // removes one that no row points to.
    const guestRule: s3.LifecycleRule = {
      id: 'expire-guest-files',
      prefix: GUEST_OBJECT_PREFIX,
      expiration: Duration.days(1),
      noncurrentVersionExpiration: Duration.days(1),
    };
    this.documents = kmsBucket('Documents', 'documents', [
      { id: 'expire-deleted-versions', noncurrentVersionExpiration: Duration.days(14) },
      audioTagRule,
      guestRule,
      {
        id: 'expire-transcribe-output',
        prefix: STT_OUTPUT_PREFIX,
        expiration: Duration.days(1),
        noncurrentVersionExpiration: Duration.days(1),
      },
      // Unsealed export copies behind a 10-minute download link (T-210 part 6): gone within a day.
      {
        id: 'expire-export-downloads',
        prefix: 'exports-tmp/',
        expiration: Duration.days(1),
        noncurrentVersionExpiration: Duration.days(1),
      },
    ]);
    this.quarantine = kmsBucket('Quarantine', 'quarantine', [
      // Clean files are copied to `documents` after the scan; whatever is left here is either
      // pending, infected (kept for review) or a deleted version.
      { id: 'expire-deleted-versions', noncurrentVersionExpiration: Duration.days(14) },
      audioTagRule,
      guestRule,
      // T-716 backstop: the hourly sweep deletes unscanned uploads at 24 h; S3 acts on day boundaries.
      {
        id: 'expire-unscanned-uploads',
        prefix: 'users/',
        expiration: Duration.days(2),
        noncurrentVersionExpiration: Duration.days(2),
      },
      // Infected copies kept for review (break-glass only; the API has no read access here).
      {
        id: 'expire-review-copies',
        prefix: 'review/',
        expiration: Duration.days(90),
        noncurrentVersionExpiration: Duration.days(14),
      },
    ]);
    // T-863 D10: after a restore the same command drops every visitor's file.
    const guestBuckets = [this.documents, this.quarantine];
    this.restoreOperator.addToPolicy(
      new iam.PolicyStatement({
        sid: 'GuestFilesDelete',
        actions: ['s3:DeleteObject', 's3:DeleteObjectVersion'],
        resources: guestBuckets.map((b) => b.arnForObjects(`${GUEST_OBJECT_PREFIX}*`)),
      }),
    );
    this.restoreOperator.addToPolicy(
      new iam.PolicyStatement({
        sid: 'GuestFilesListVersions',
        actions: ['s3:ListBucketVersions'],
        resources: guestBuckets.map((b) => b.bucketArn),
        conditions: { StringLike: { 's3:prefix': `${GUEST_OBJECT_PREFIX}*` } },
      }),
    );
    this.traces = kmsBucket('Traces', 'traces', [
      {
        id: 'expire-traces',
        expiration: Duration.days(RETENTION.traceDays),
        noncurrentVersionExpiration: Duration.days(1),
      },
    ]);
    this.compliance = kmsBucket('Compliance', 'compliance', []);
    this.mobileSymbols = new s3.Bucket(this, 'MobileSymbols', {
      ...common,
      // An environment that names no account synthesizes account-agnostic: resolve it at deploy.
      bucketName: mobileSymbolsBucketName(props.envName, Stack.of(this).account || Aws.ACCOUNT_ID),
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: props.objectKey,
      bucketKeyEnabled: true,
      serverAccessLogsBucket: this.accessLogs,
      serverAccessLogsPrefix: 'mobile-symbols/',
      lifecycleRules: [
        abortUploads,
        dropDeleteMarkers,
        {
          id: 'expire-symbols',
          expiration: Duration.days(RETENTION.mobileSymbolsDays),
          noncurrentVersionExpiration: Duration.days(30),
        },
      ],
    });
    // Only the release workflow's role may write, overwrite or delete a symbol file, whatever any IAM
    // policy says. Lifecycle expiry is S3's own and is not a principal's request.
    const account = Stack.of(this).account || Aws.ACCOUNT_ID;
    this.mobileSymbols.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'DenyWritesExceptReleaseRole',
        effect: iam.Effect.DENY,
        principals: [new iam.AnyPrincipal()],
        actions: ['s3:PutObject', 's3:PutObjectAcl', 's3:DeleteObject*'],
        resources: [this.mobileSymbols.arnForObjects('*')],
        conditions: {
          ArnNotEquals: {
            'aws:PrincipalArn': `arn:aws:iam::${account}:role/${mobileSymbolsUploadRoleName(props.envName)}`,
          },
        },
      }),
    );
    this.practiceAudio = kmsBucket('PracticeAudio', 'practice-audio', [
      {
        id: 'expire-practice-audio',
        expiration: Duration.days(RETENTION.practiceAudioDays),
        noncurrentVersionExpiration: Duration.days(1),
      },
    ]);
  }
}
