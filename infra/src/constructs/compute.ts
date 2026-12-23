import { RemovalPolicy, Stack } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as iam from 'aws-cdk-lib/aws-iam';
import type * as kms from 'aws-cdk-lib/aws-kms';
import * as logs from 'aws-cdk-lib/aws-logs';
import type * as s3 from 'aws-cdk-lib/aws-s3';
import type * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import { Construct } from 'constructs';
import type { EnvConfig } from '../config.js';
import { taskRoleName } from '../org-guardrails.js';
import type { AppSecretName } from './secrets.js';
import { AUDIO_OBJECTS, STT_OUTPUT_PREFIX, USER_OBJECT_PREFIXES } from './storage.js';

export interface ComputeProps {
  readonly config: EnvConfig;
  readonly vpc: ec2.IVpc;
  readonly keys: {
    readonly data: kms.IKey;
    readonly objects: kms.IKey;
    readonly secrets: kms.IKey;
    readonly telemetry: kms.IKey;
    readonly credentials: kms.IKey;
    readonly importKey: kms.IKey;
    readonly notify: kms.IKey;
  };
  readonly buckets: {
    readonly documents: s3.IBucket;
    readonly quarantine: s3.IBucket;
    readonly traces: s3.IBucket;
    readonly practiceAudio: s3.IBucket;
    readonly deletionLedger: s3.IBucket;
  };
  readonly appSecrets: Record<string, secretsmanager.ISecret>;
  /** Buckets that hold logs; app roles get an explicit deny on tampering. */
  readonly logBuckets: s3.IBucket[];
  readonly dbInstanceResourceId: string;
}

/**
 * `privacyWorkers` runs the same workers image with `WORKER_ROLE=privacy` (T-510 G11, ADR-0026): it
 * alone may unwrap user DEKs, so the fleet that parses hostile input (email, crawled pages) cannot.
 */
export type ServiceName = 'api' | 'workers' | 'privacyWorkers';

/**
 * Which third-party secrets each service's execution role may inject (least privilege; the Stripe
 * rows are the table in ADR-0026's T-508 refinement). A secret not listed for a service is not
 * readable by its tasks at all.
 */
export const SECRETS_BY_SERVICE: Record<ServiceName, readonly AppSecretName[]> = {
  // Sign-in, Gmail consent, Checkout and the Customer Portal, Stripe webhook verification.
  api: [
    'workos-api-key',
    'google-oauth-client',
    'stripe-secret-key',
    'stripe-webhook-secret',
    'kv-key-secret',
    // T-717: derive the unsubscribe token and suppression hashes (K_notify).
    'notify-hmac-key',
  ],
  // Model and embedding calls, Gmail sync, billing sync, meter reporter, reconcile (K_billing).
  workers: [
    'anthropic-api-key',
    'voyage-api-key',
    'google-oauth-client',
    'stripe-secret-key',
    'stripe-billing-hmac-key',
    'notify-hmac-key',
    // T-714: the shared crawl budget's key HMAC (not kv-key-secret, which stays API-only).
    'crawl-key-secret',
  ],
  // Account deletion hooks: WorkOS user, Google grant revoke, Stripe subscription cancel.
  privacyWorkers: ['workos-api-key', 'google-oauth-client', 'stripe-secret-key'],
};

/**
 * ECS Fargate cluster plus one task role and one security group per service.
 * Services and task definitions arrive with their images (T-104, T-409); the
 * roles are fixed here so their permissions are reviewed in one place.
 * Policies list exact actions only: no `*` actions on data services.
 */
/** The encryption context every Gmail refresh-token call must carry (T-504, TM-INB-01). */
const gmailTokenContext = {
  StringEquals: {
    'kms:EncryptionContext:table': 'gmail_connections',
    'kms:EncryptionContext:column': 'enc_refresh_token',
  },
  Null: { 'kms:EncryptionContext:user_id': 'false', 'kms:EncryptionContext:row_id': 'false' },
};

/** Resume import staging keys (ADR-0026 amendment): every call names its user and import. */
const importKeyContext = {
  StringEquals: { 'kms:EncryptionContext:purpose': 'resume_import' },
  Null: { 'kms:EncryptionContext:user_id': 'false', 'kms:EncryptionContext:import_id': 'false' },
};

/**
 * The context every push-secret call must carry (T-717 §13): the fixed purpose, plus the user and
 * subscription ids, so a ciphertext cannot be replayed onto another subscription.
 */
const pushContext = {
  StringEquals: { 'kms:EncryptionContext:purpose': 'push' },
  Null: {
    'kms:EncryptionContext:user_id': 'false',
    'kms:EncryptionContext:subscription_id': 'false',
  },
};

export class Compute extends Construct {
  public readonly cluster: ecs.Cluster;
  /** One execution role per service, so each injects only its own secrets. */
  public readonly executionRoles: Record<ServiceName, iam.Role>;
  public readonly taskRoles: Record<ServiceName, iam.Role>;
  public readonly securityGroups: Record<ServiceName, ec2.SecurityGroup>;
  public readonly logGroups: Record<ServiceName, logs.LogGroup>;

  /** Fixes task role names so the organization SCP's exemption matches them (org-guardrails.ts). */
  private readonly envName: string;

  constructor(scope: Construct, id: string, props: ComputeProps) {
    super(scope, id);
    this.envName = props.config.name;
    const removalPolicy = props.config.retainData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY;
    this.cluster = this.createCluster(props, removalPolicy);

    const mkLogs = (name: string): logs.LogGroup =>
      new logs.LogGroup(this, `${name}Logs`, {
        retention: logs.RetentionDays.THREE_MONTHS,
        encryptionKey: props.keys.telemetry,
        removalPolicy,
      });
    this.logGroups = {
      api: mkLogs('Api'),
      workers: mkLogs('Workers'),
      privacyWorkers: mkLogs('PrivacyWorkers'),
    };

    const { account, region } = Stack.of(this);
    const ecsTasks = new iam.ServicePrincipal('ecs-tasks.amazonaws.com', {
      conditions: {
        ArnLike: { 'aws:SourceArn': `arn:aws:ecs:${region}:${account}:*` },
        StringEquals: { 'aws:SourceAccount': account },
      },
    });
    this.executionRoles = {
      api: this.createExecutionRole('Api', 'api', ecsTasks, props),
      workers: this.createExecutionRole('Workers', 'workers', ecsTasks, props),
      privacyWorkers: this.createExecutionRole('PrivacyWorkers', 'privacyWorkers', ecsTasks, props),
    };
    this.taskRoles = this.createTaskRoles(ecsTasks, props);
    this.securityGroups = this.createSecurityGroups(props.vpc);
  }

  private createCluster(props: ComputeProps, removalPolicy: RemovalPolicy): ecs.Cluster {
    const execLogGroup = new logs.LogGroup(this, 'ExecLogs', {
      retention: logs.RetentionDays.THREE_MONTHS,
      encryptionKey: props.keys.telemetry,
      removalPolicy,
    });
    return new ecs.Cluster(this, 'Cluster', {
      vpc: props.vpc,
      containerInsightsV2: ecs.ContainerInsights.ENHANCED,
      executeCommandConfiguration: {
        kmsKey: props.keys.telemetry,
        logging: ecs.ExecuteCommandLogging.OVERRIDE,
        logConfiguration: { cloudWatchLogGroup: execLogGroup, cloudWatchEncryptionEnabled: true },
      },
    });
  }

  /** Execution role: pull images, write this service's logs, inject this service's secrets. */
  private createExecutionRole(
    name: string,
    service: ServiceName,
    assumedBy: iam.IPrincipal,
    props: ComputeProps,
  ): iam.Role {
    const { account, region } = Stack.of(this);
    const role = new iam.Role(this, `${name}ExecutionRole`, {
      assumedBy,
      description: `ECS task execution (${name}): image pull, logs, its own secrets`,
    });
    role.addToPolicy(
      new iam.PolicyStatement({ actions: ['ecr:GetAuthorizationToken'], resources: ['*'] }),
    );
    role.addToPolicy(
      new iam.PolicyStatement({
        actions: [
          'ecr:BatchCheckLayerAvailability',
          'ecr:GetDownloadUrlForLayer',
          'ecr:BatchGetImage',
        ],
        resources: [`arn:aws:ecr:${region}:${account}:repository/autopilot/*`],
      }),
    );
    role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
        resources: [`${this.logGroups[service].logGroupArn}:*`],
      }),
    );
    const secrets = SECRETS_BY_SERVICE[service].map((n) => {
      const secret = props.appSecrets[n];
      if (secret === undefined) throw new Error(`app secret ${n} is not defined`);
      return secret;
    });
    this.grantSecretRead(role, secrets, props.keys.secrets);
    return role;
  }

  private createTaskRoles(
    assumedBy: iam.IPrincipal,
    props: ComputeProps,
  ): Record<ServiceName, iam.Role> {
    const { keys, buckets } = props;
    const { account, region } = Stack.of(this);
    const objectRw = ['s3:GetObject', 's3:GetObjectVersion', 's3:PutObject', 's3:DeleteObject'];
    const dbConnect = new iam.PolicyStatement({
      sid: 'RdsIamAuth',
      actions: ['rds-db:connect'],
      resources: [
        `arn:aws:rds-db:${region}:${account}:dbuser:${props.dbInstanceResourceId}/autopilot_app`,
      ],
    });

    const api = this.mkTaskRole(
      'Api',
      assumedBy,
      'API task: documents, practice audio, envelope keys',
    );
    api.addToPolicy(dbConnect);
    api.addToPolicy(
      new iam.PolicyStatement({
        actions: objectRw,
        // T-109 file store: signed PUT into quarantine, sniff and scan there, copy to clean.
        resources: [
          buckets.documents.arnForObjects('*'),
          buckets.quarantine.arnForObjects('*'),
          buckets.practiceAudio.arnForObjects('*'),
        ],
      }),
    );
    // T-602: practice-audio PUTs carry the retention=24h tag, so the lifecycle backstop applies.
    api.addToPolicy(
      new iam.PolicyStatement({
        sid: 'PracticeAudioTag',
        actions: ['s3:PutObjectTagging'],
        // The signed upload into quarantine and the API's clean copy both carry the tag.
        resources: [
          buckets.quarantine.arnForObjects(AUDIO_OBJECTS),
          buckets.documents.arnForObjects(AUDIO_OBJECTS),
        ],
      }),
    );
    api.addToPolicy(
      this.s3KeyUse(keys.objects, [buckets.documents, buckets.practiceAudio, buckets.quarantine]),
    );
    // Per-user envelope keys (T-104): direct use of the data key, only with a
    // user_id encryption context. T-104 must pass { user_id } on every call.
    api.addToPolicy(
      new iam.PolicyStatement({
        sid: 'EnvelopeKeysPerUser',
        actions: ['kms:Encrypt', 'kms:Decrypt', 'kms:GenerateDataKey'],
        resources: [keys.data.keyArn],
        conditions: { Null: { 'kms:EncryptionContext:user_id': 'false' } },
      }),
    );

    // Gmail credentials (T-504, TM-INB-01): the API seals a refresh token at consent and can never
    // open one. Every call must carry the row's encryption context for gmail_connections.
    api.addToPolicy(
      new iam.PolicyStatement({
        sid: 'GmailTokenSealOnly',
        actions: ['kms:Encrypt'],
        resources: [keys.credentials.keyArn],
        conditions: gmailTokenContext,
      }),
    );

    // Staged resume text (ADR-0026 amendment): the API only opens it, to show it read-only during
    // the 24-hour review. It can never mint a staging key or re-wrap the text under a user DEK.
    api.addToPolicy(
      new iam.PolicyStatement({
        sid: 'ImportStagingOpen',
        actions: ['kms:Decrypt'],
        resources: [keys.importKey.keyArn],
        conditions: importKeyContext,
      }),
    );

    // Push subscription secrets (T-717): the API seals at subscribe and can never open one.
    api.addToPolicy(
      new iam.PolicyStatement({
        sid: 'PushSecretSealOnly',
        actions: ['kms:Encrypt'],
        resources: [keys.notify.keyArn],
        conditions: pushContext,
      }),
    );

    // Workers get the objects key only, and only through S3 for their buckets.
    const workers = this.mkTaskRole(
      'Workers',
      assumedBy,
      'Workers: traces, documents (read and write), resume sandbox; no user keys',
    );
    workers.addToPolicy(dbConnect);
    workers.addToPolicy(
      new iam.PolicyStatement({
        actions: objectRw,
        resources: [buckets.traces.arnForObjects('*')],
      }),
    );
    workers.addToPolicy(
      new iam.PolicyStatement({
        actions: ['s3:GetObject', 's3:GetObjectVersion', 's3:PutObject'],
        resources: [buckets.documents.arnForObjects('*')],
      }),
    );
    // No data-key statement here (T-510 G11, ADR-0026): DEK unwrap lives in PrivacyWorkers.
    workers.addToPolicy(this.s3KeyUse(keys.objects, [buckets.traces, buckets.documents]));
    // The inbox worker is the only code that opens a Gmail token (sync, undo, revoke on disconnect).
    workers.addToPolicy(
      new iam.PolicyStatement({
        sid: 'GmailTokenOpen',
        actions: ['kms:Decrypt'],
        resources: [keys.credentials.keyArn],
        conditions: gmailTokenContext,
      }),
    );

    // Resume import (T-203): a fresh staging key per import, never a user DEK (ADR-0026 amendment).
    workers.addToPolicy(
      new iam.PolicyStatement({
        sid: 'ImportStagingKeys',
        actions: ['kms:GenerateDataKey', 'kms:Decrypt'],
        resources: [keys.importKey.keyArn],
        conditions: importKeyContext,
      }),
    );

    // Only the notify job opens a push secret. The task role is shared with the other worker
    // loops, so the CloudTrail alarm on any other caller (platform-stack) is the second control.
    workers.addToPolicy(
      new iam.PolicyStatement({
        sid: 'PushSecretOpen',
        actions: ['kms:Decrypt'],
        resources: [keys.notify.keyArn],
        conditions: pushContext,
      }),
    );

    this.addPracticeVoice(workers, props);

    const privacyWorkers = this.createPrivacyWorkersRole(assumedBy, props, dbConnect);
    for (const role of [api, workers, privacyWorkers])
      role.addToPolicy(this.denyLogTampering(props));
    return { api, workers, privacyWorkers };
  }

  /**
   * T-602 voice practice on the general workers (design sections 3 and 4). Transcribe runs with the
   * caller's credentials: it reads the clean audio object and writes `stt/<uuid>.json` back into
   * the clean bucket, encrypted with the objects key. Job names are `stt-<uuid>`; the worker deletes
   * the job, its output and the audio (both buckets) right after reading the transcript.
   */
  private addPracticeVoice(role: iam.Role, props: ComputeProps): void {
    const { keys, buckets } = props;
    const { account, region } = Stack.of(this);
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'TranscribeStartPinnedOutput',
        actions: ['transcribe:StartTranscriptionJob'],
        // StartTranscriptionJob has no resource type; the output location and key are pinned.
        resources: ['*'],
        conditions: {
          StringEquals: {
            'transcribe:OutputBucketName': buckets.documents.bucketName,
            'transcribe:OutputEncryptionKMSKeyId': keys.objects.keyArn,
          },
          StringLike: { 'transcribe:OutputKey': `${STT_OUTPUT_PREFIX}*` },
        },
      }),
    );
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'TranscribeOwnJobs',
        actions: ['transcribe:GetTranscriptionJob', 'transcribe:DeleteTranscriptionJob'],
        resources: [`arn:aws:transcribe:${region}:${account}:transcription-job/stt-*`],
      }),
    );
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'PracticeAudioDelete',
        actions: ['s3:DeleteObject', 's3:DeleteObjectVersion'],
        resources: [
          buckets.quarantine.arnForObjects(AUDIO_OBJECTS),
          buckets.documents.arnForObjects(AUDIO_OBJECTS),
          buckets.documents.arnForObjects(`${STT_OUTPUT_PREFIX}*`),
        ],
      }),
    );
    role.addToPolicy(this.audioVersionList('PracticeAudioListVersions', buckets));
    // Transcribe encrypts its output with the objects key on the caller's behalf.
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'TranscribeOutputKey',
        actions: ['kms:Encrypt', 'kms:GenerateDataKey', 'kms:Decrypt'],
        resources: [keys.objects.keyArn],
        conditions: {
          StringEquals: { 'kms:ViaService': `transcribe.${region}.amazonaws.com` },
        },
      }),
    );
  }

  /**
   * Lists versions only under the practice-audio and `stt/` prefixes, so a purge can delete every
   * version of an object (CO-14) without being able to list anything else in either bucket.
   */
  private audioVersionList(sid: string, buckets: ComputeProps['buckets']): iam.PolicyStatement {
    return new iam.PolicyStatement({
      sid,
      actions: ['s3:ListBucketVersions'],
      resources: [buckets.quarantine.bucketArn, buckets.documents.bucketArn],
      conditions: { StringLike: { 's3:prefix': [AUDIO_OBJECTS, `${STT_OUTPUT_PREFIX}*`] } },
    });
  }

  /**
   * Privacy workers (T-510 G11, ADR-0026): export, export-download cleanup and account deletion.
   * The only role besides the API that may use the data key, and only to unwrap a user's DEK.
   */
  private createPrivacyWorkersRole(
    assumedBy: iam.IPrincipal,
    props: ComputeProps,
    dbConnect: iam.PolicyStatement,
  ): iam.Role {
    const { keys, buckets } = props;
    const role = this.mkTaskRole(
      'PrivacyWorkers',
      assumedBy,
      'Privacy workers: data export, export cleanup, account deletion; user key unwrap',
    );
    role.addToPolicy(dbConnect);
    // Account deletion (T-701 1e, google.revoke): opens the user's Gmail refresh token once, to
    // revoke the grant at Google before the row is deleted. Same key and context as the inbox worker.
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'GmailTokenRevokeOnDeletion',
        actions: ['kms:Decrypt'],
        resources: [keys.credentials.keyArn],
        conditions: gmailTokenContext,
      }),
    );
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'DocumentsReadWrite',
        actions: ['s3:GetObject', 's3:GetObjectVersion', 's3:PutObject'],
        resources: [buckets.documents.arnForObjects('*')],
      }),
    );
    // Data export (T-210): the worker deletes the sealed archive at expiry and each decrypted
    // download copy after its link dies. Delete is scoped to those two prefixes only.
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'ExportObjectsDelete',
        actions: ['s3:DeleteObject'],
        resources: [
          buckets.documents.arnForObjects('exports/*'),
          buckets.documents.arnForObjects('exports-tmp/*'),
        ],
      }),
    );
    // T-602 audio sweeper (privacy.audio_sweep, CO-14): deletes every version of stale practice audio
    // in both T-109 buckets and of leftover Transcribe output; lists versions only under those prefixes.
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'AudioSweepDelete',
        actions: ['s3:DeleteObject', 's3:DeleteObjectVersion'],
        resources: [
          buckets.quarantine.arnForObjects(AUDIO_OBJECTS),
          buckets.documents.arnForObjects(AUDIO_OBJECTS),
          buckets.documents.arnForObjects(`${STT_OUTPUT_PREFIX}*`),
        ],
      }),
    );
    role.addToPolicy(this.audioVersionList('AudioSweepListVersions', buckets));
    this.addAccountDeletionObjects(role, buckets);
    // The daily AI opt-out check (privacy.ai_optout_check) runs here with the other scheduled jobs.
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'AiOptOutCheck',
        actions: ['organizations:DescribeEffectivePolicy'],
        // Organizations has no resource type for an effective-policy read.
        resources: ['*'],
      }),
    );
    // ADR-0024: the export worker unwraps the user's DEK to decrypt E columns and files. Decrypt
    // only (never Encrypt or GenerateDataKey), and only for a wrapped user DEK.
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'EnvelopeKeysUnwrapOnly',
        actions: ['kms:Decrypt'],
        resources: [keys.data.keyArn],
        conditions: {
          Null: { 'kms:EncryptionContext:user_id': 'false' },
          StringEquals: { 'kms:EncryptionContext:purpose': 'user_dek' },
        },
      }),
    );
    // Deletion ledger (T-210 3.5): write-once entries; no read, no delete (Object Lock as well).
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'DeletionLedgerPut',
        actions: ['s3:PutObject'],
        resources: [buckets.deletionLedger.arnForObjects('deletion-ledger/*')],
      }),
    );
    role.addToPolicy(this.s3KeyUse(keys.objects, [buckets.documents, buckets.deletionLedger]));
    return role;
  }

  /**
   * Account deletion (T-210 3.2 step 3, T-701): erases every version under the user's prefixes in
   * each bucket that holds user objects. Listing is limited to the same prefixes.
   */
  private addAccountDeletionObjects(role: iam.Role, buckets: ComputeProps['buckets']): void {
    const userBuckets = [buckets.documents, buckets.quarantine, buckets.traces];
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'AccountDeletionObjects',
        actions: ['s3:DeleteObject', 's3:DeleteObjectVersion'],
        resources: userBuckets.flatMap((b) =>
          USER_OBJECT_PREFIXES.map((p) => b.arnForObjects(`${p}*`)),
        ),
      }),
    );
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'AccountDeletionListVersions',
        actions: ['s3:ListBucketVersions'],
        resources: userBuckets.map((b) => b.bucketArn),
        conditions: { StringLike: { 's3:prefix': USER_OBJECT_PREFIXES.map((p) => `${p}*`) } },
      }),
    );
  }

  /**
   * KMS for S3 SSE only (T-005 S2): the key can be used only by S3 on this
   * role's behalf, and only for objects in the listed buckets.
   */
  private s3KeyUse(key: kms.IKey, bucketsUsed: s3.IBucket[]): iam.PolicyStatement {
    return new iam.PolicyStatement({
      actions: ['kms:Decrypt', 'kms:GenerateDataKey'],
      resources: [key.keyArn],
      conditions: {
        StringEquals: { 'kms:ViaService': `s3.${Stack.of(this).region}.amazonaws.com` },
        // With S3 Bucket Keys the context is the bucket ARN.
        StringLike: { 'kms:EncryptionContext:aws:s3:arn': bucketsUsed.map((b) => b.bucketArn) },
      },
    });
  }

  /** App roles can never delete or reconfigure logs (T-005 S4, TM-OBS-02). */
  private denyLogTampering(props: ComputeProps): iam.PolicyStatement {
    const { account, region } = Stack.of(this);
    const logBuckets = props.logBuckets;
    return new iam.PolicyStatement({
      sid: 'DenyLogTampering',
      effect: iam.Effect.DENY,
      actions: [
        's3:DeleteObject*',
        's3:PutBucket*',
        's3:PutLifecycleConfiguration',
        's3:PutObjectRetention',
        's3:PutObjectLegalHold',
        's3:BypassGovernanceRetention',
        'logs:Delete*',
        'logs:PutRetentionPolicy',
        'cloudtrail:StopLogging',
        'cloudtrail:DeleteTrail',
        'cloudtrail:UpdateTrail',
        'cloudtrail:PutEventSelectors',
      ],
      resources: [
        ...logBuckets.flatMap((b) => [b.bucketArn, b.arnForObjects('*')]),
        `arn:aws:logs:${region}:${account}:log-group:*`,
        `arn:aws:cloudtrail:${region}:${account}:trail/*`,
      ],
    });
  }

  private createSecurityGroups(vpc: ec2.IVpc): Record<ServiceName, ec2.SecurityGroup> {
    const mkSg = (name: string, description: string): ec2.SecurityGroup =>
      new ec2.SecurityGroup(this, `${name}Sg`, { vpc, description, allowAllOutbound: false });
    const api = mkSg('Api', 'API tasks: ingress from the load balancer only');
    const workers = mkSg('Workers', 'Workers: no ingress');
    const privacyWorkers = mkSg('PrivacyWorkers', 'Privacy workers: no ingress');
    // Egress: HTTPS out (AWS endpoints, Anthropic, Voyage, WorkOS, ATS pages).
    // TODO(T-409): per-service egress allowlists and crawler egress through a
    // proxy / AWS Network Firewall (T-005 S3); security groups cannot filter by domain.
    for (const sg of [api, workers, privacyWorkers])
      sg.addEgressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(443), 'HTTPS egress');
    return { api, workers, privacyWorkers };
  }

  private mkTaskRole(name: string, assumedBy: iam.IPrincipal, description: string): iam.Role {
    const service = name.replace(/(?<=[a-z])(?=[A-Z])/gu, '-').toLowerCase();
    return new iam.Role(this, `${name}TaskRole`, {
      assumedBy,
      description,
      roleName: taskRoleName(this.envName, service),
    });
  }

  private grantSecretRead(role: iam.Role, secrets: secretsmanager.ISecret[], key: kms.IKey): void {
    if (secrets.length === 0) return;
    role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['secretsmanager:GetSecretValue', 'secretsmanager:DescribeSecret'],
        resources: secrets.map((s) => s.secretArn),
      }),
    );
    role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['kms:Decrypt'],
        resources: [key.keyArn],
        conditions: {
          StringEquals: {
            'kms:ViaService': `secretsmanager.${Stack.of(this).region}.amazonaws.com`,
          },
        },
      }),
    );
  }
}
