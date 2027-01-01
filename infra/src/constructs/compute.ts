import { RemovalPolicy, Stack } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as iam from 'aws-cdk-lib/aws-iam';
import type * as kms from 'aws-cdk-lib/aws-kms';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as servicediscovery from 'aws-cdk-lib/aws-servicediscovery';
import type * as s3 from 'aws-cdk-lib/aws-s3';
import type * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import { Construct } from 'constructs';
import type { EnvConfig } from '../config.js';
import { clusterName, migrateExecutionRoleName, migrateLogGroupName } from '../names.js';
import { taskRoleName } from '../org-guardrails.js';
import type { AppSecretName } from './secrets.js';
import {
  AUDIO_OBJECTS,
  GUEST_OBJECT_PREFIX,
  SHARED_OBJECT_PREFIX,
  STT_OUTPUT_PREFIX,
  USER_OBJECT_PREFIXES,
} from './storage.js';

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
    readonly sharedCopies: kms.IKey;
    readonly notify: kms.IKey;
    readonly auditExport: kms.IKey;
    readonly tokenSigning: { readonly published: readonly kms.IKey[] };
  };
  readonly buckets: {
    readonly documents: s3.IBucket;
    readonly quarantine: s3.IBucket;
    readonly traces: s3.IBucket;
    readonly practiceAudio: s3.IBucket;
    readonly deletionLedger: s3.IBucket;
    readonly auditExport: s3.IBucket;
  };
  readonly appSecrets: Record<string, secretsmanager.ISecret>;
  /** Buckets that hold logs; app roles get an explicit deny on tampering. */
  readonly logBuckets: s3.IBucket[];
  readonly dbInstanceResourceId: string;
}

/**
 * `privacyWorkers` runs the same workers image with `WORKER_ROLE=privacy` (T-510 G11, ADR-0026): it
 * alone may unwrap user DEKs, so the fleets that parse hostile input (email, crawled pages) cannot.
 * `gmailWorkers` runs it with `WORKER_ROLE=gmail` (CO-18, TM-INB-01): it alone opens Gmail refresh
 * tokens in normal operation, so a crawler, ATS or resume compromise in `workers` cannot.
 * `crawlWorkers` runs it with `WORKER_ROLE=crawl` (T-950): the board crawl's lane loops, which fetch
 * hostile pages. Its task role holds the database login, the crawl budget cache and nothing else:
 * no bucket, no key, no user DEK, no Gmail token, so a compromise through a crawled page reaches
 * only the crawl's own database access and the shared host budget.
 */
export type ServiceName =
  | 'api'
  | 'workers'
  | 'privacyWorkers'
  | 'gmailWorkers'
  | 'crawlWorkers'
  | 'web'
  | 'admin'
  | 'scanner'
  | 'employerApi'
  | 'employerWeb'
  | 'employerWorker';
// T-965 part 5: employerApi (the api image's employer.js), employerWeb and employerWorker (T-968, the
// workers image's employer.js) exist only where the employer product is configured
// (`services.employer`), like gmailWorkers with Gmail.

/**
 * The database login each task role may connect as (T-702 part 2, migration 0057). One login per role:
 * a role that can mint a token for one login cannot become another, and the SCP names the roles.
 */
export const DB_LOGIN_BY_SERVICE = {
  api: 'autopilot_app_login',
  workers: 'autopilot_worker_login',
  privacyWorkers: 'autopilot_privacy_login',
  // CO-18: its own login on the autopilot_worker group, as the privacy fleet has (migration co18).
  gmailWorkers: 'autopilot_gmail_login',
  // T-950: the crawl fleet's own login on the autopilot_worker group, as the gmail fleet has.
  crawlWorkers: 'autopilot_crawl_login',
  admin: 'autopilot_support_login',
  // T-965 D4: a member of autopilot_employer only; no grant on any candidate table.
  employerApi: 'autopilot_employer_login',
} as const satisfies Partial<Record<ServiceName, string>>;
/**
 * The employer worker's two logins (T-968 part 4c), one per loop: listing published jobs and checking
 * company domains. Each is a member of its own narrow role only, so neither loop can do the other's work.
 */
export const EMPLOYER_WORKER_LOGINS = {
  listing: 'autopilot_listing_login',
  verifier: 'autopilot_verifier_login',
} as const;
export const MIGRATOR_LOGIN = 'autopilot_migrator_login';
/** The Service Connect namespace: `api.autopilot.internal`, `scanner.autopilot.internal`. */
export const SERVICE_NAMESPACE = 'autopilot.internal';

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
    // T-991: hashes sign-up codes; shared with the admin console only.
    'invite-code-key',
    // T-717: derive the unsubscribe token and suppression hashes (K_notify).
    'notify-hmac-key',
    // T-702: the AUTH_* keys, the cookie password and the contact keys the API cannot boot without.
    'api-auth-keys',
    'contact-keys',
    // CO-24: fingerprints of account and contact emails, for the shared-mailbox signal.
    'email-fingerprint-key',
    // T-802: verifies the web's signed client assertion (the web signs with the same secret).
    'client-assertion-key',
  ],
  // Model and embedding calls, billing sync, meter reporter, reconcile (K_billing). No Google
  // client: Gmail sync moved to gmailWorkers (CO-18).
  workers: [
    'anthropic-api-key',
    'voyage-api-key',
    'stripe-secret-key',
    'stripe-billing-hmac-key',
    'notify-hmac-key',
    // T-714: the shared crawl budget's key HMAC (not kv-key-secret, which stays API-only).
    'crawl-key-secret',
    // T-604: sealed contact data is opened by the outreach jobs.
    'contact-keys',
  ],
  // Account deletion hooks: WorkOS user, Google grant revoke, Stripe subscription cancel.
  privacyWorkers: ['workos-api-key', 'google-oauth-client', 'stripe-secret-key'],
  // Gmail sync, undo, disconnect and the poll (CO-18): the token refresh and the mail classifier.
  gmailWorkers: ['anthropic-api-key', 'google-oauth-client'],
  // The board crawl (T-950): the shared host budget's key HMAC and nothing else. No model, billing,
  // Google or contact secret: it fetches hostile pages and holds nothing worth taking.
  crawlWorkers: ['crawl-key-secret'],
  // The web app holds no credential of its own beyond the key that signs the visitor address for
  // the API (T-802): the only secret it reads, and one only the API shares.
  web: ['client-assertion-key'],
  // Staff sign-in through the WorkOS staff organization, and the session cookie seal (T-512).
  admin: ['workos-api-key', 'admin-session-secret', 'invite-code-key'],
  // ClamAV needs nothing and is never handed a credential.
  scanner: [],
  // T-965 part 5: the employer's own secrets only. No candidate key, auth secret or HMAC.
  employerApi: ['employer-auth-keys', 'employer-client-assertion-key'],
  // Signs the visitor's address for the employer API, as the candidate web does (T-802).
  employerWeb: ['employer-client-assertion-key'],
  // T-968: checks company domains and needs no credential. T-969 adds the embedding key when it
  // switches listing on; until then there is nothing here to take.
  employerWorker: [],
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

/** Copies employers receive (T-969 D8): every call names the organisation and the copy. */
const sharedCopyContext = {
  Null: { 'kms:EncryptionContext:org_id': 'false', 'kms:EncryptionContext:copy_id': 'false' },
};

/**
 * Experience note keys (T-741 D4, ADR-0026 amendment): the same CMK, a purpose of their own, and
 * exactly three context keys, so a statement for notes can never mint or open an import key.
 */
const noteKeyContext = {
  StringEquals: { 'kms:EncryptionContext:purpose': 'experience_note' },
  Null: { 'kms:EncryptionContext:user_id': 'false', 'kms:EncryptionContext:note_id': 'false' },
  'ForAllValues:StringEquals': {
    'kms:EncryptionContextKeys': ['purpose', 'user_id', 'note_id'],
  },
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

/**
 * The services every environment runs; the gmail workers exist only where Gmail is configured, and
 * the employer services only where the employer product is.
 */
export type CoreService = Exclude<
  ServiceName,
  'gmailWorkers' | 'employerApi' | 'employerWeb' | 'employerWorker'
>;
/**
 * One value per service. `gmailWorkers` is present only where Gmail is configured (CO-18), and the
 * employer services only where the employer product is (T-965): their roles, security groups and
 * log groups do nothing without the services, and cost platform-stack resources.
 */
export type ServiceMap<T> = Readonly<Record<CoreService, T>> & {
  readonly gmailWorkers?: T;
  readonly employerApi?: T;
  readonly employerWeb?: T;
  readonly employerWorker?: T;
};

/** The value for a service, or a clear error when the service is not built in this environment. */
export function forService<T>(map: ServiceMap<T>, service: ServiceName): T {
  const v = (map as Partial<Record<ServiceName, T>>)[service];
  if (v === undefined) throw new Error(`${service} is not built in this environment`);
  return v;
}

export class Compute extends Construct {
  public readonly cluster: ecs.Cluster;
  /** One execution role per service, so each injects only its own secrets. */
  public readonly executionRoles: ServiceMap<iam.Role>;
  public readonly taskRoles: ServiceMap<iam.Role>;
  public readonly securityGroups: ServiceMap<ec2.SecurityGroup>;
  public readonly logGroups: ServiceMap<logs.LogGroup>;
  /** The one-off migrate task (T-702 section 7): its own roles, log group and security group. */
  public readonly migrate: {
    readonly executionRole: iam.Role;
    readonly taskRole: iam.Role;
    readonly logGroup: logs.LogGroup;
    readonly securityGroup: ec2.SecurityGroup;
  };

  /** Fixes task role names so the organization SCP's exemption matches them (org-guardrails.ts). */
  private readonly envName: string;

  constructor(scope: Construct, id: string, props: ComputeProps) {
    super(scope, id);
    this.envName = props.config.name;
    const gmail = props.config.services.gmail !== undefined;
    const employer = props.config.services.employer !== undefined;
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
      ...(gmail ? { gmailWorkers: mkLogs('GmailWorkers') } : {}),
      crawlWorkers: mkLogs('CrawlWorkers'),
      web: mkLogs('Web'),
      admin: mkLogs('Admin'),
      scanner: mkLogs('Scanner'),
      ...(employer
        ? {
            employerApi: mkLogs('EmployerApi'),
            employerWeb: mkLogs('EmployerWeb'),
            employerWorker: mkLogs('EmployerWorker'),
          }
        : {}),
    };

    const { account, region } = Stack.of(this);
    const ecsTasks = new iam.ServicePrincipal('ecs-tasks.amazonaws.com', {
      conditions: {
        ArnLike: { 'aws:SourceArn': `arn:aws:ecs:${region}:${account}:*` },
        StringEquals: { 'aws:SourceAccount': account },
      },
    });
    const role = (id: string, service: ServiceName) =>
      this.createExecutionRole(id, service, ecsTasks, props);
    this.executionRoles = {
      api: role('Api', 'api'),
      workers: role('Workers', 'workers'),
      privacyWorkers: role('PrivacyWorkers', 'privacyWorkers'),
      ...(gmail ? { gmailWorkers: role('GmailWorkers', 'gmailWorkers') } : {}),
      crawlWorkers: role('CrawlWorkers', 'crawlWorkers'),
      web: role('Web', 'web'),
      admin: role('Admin', 'admin'),
      scanner: role('Scanner', 'scanner'),
      ...(employer
        ? {
            employerApi: role('EmployerApi', 'employerApi'),
            employerWeb: role('EmployerWeb', 'employerWeb'),
            employerWorker: role('EmployerWorker', 'employerWorker'),
          }
        : {}),
    };
    this.taskRoles = this.createTaskRoles(ecsTasks, props);
    this.securityGroups = this.createSecurityGroups(props.vpc, gmail, employer);
    this.migrate = this.createMigrate(ecsTasks, props, removalPolicy);
  }

  private createCluster(props: ComputeProps, removalPolicy: RemovalPolicy): ecs.Cluster {
    const execLogGroup = new logs.LogGroup(this, 'ExecLogs', {
      retention: logs.RetentionDays.THREE_MONTHS,
      encryptionKey: props.keys.telemetry,
      removalPolicy,
    });
    return new ecs.Cluster(this, 'Cluster', {
      clusterName: clusterName(this.envName),
      vpc: props.vpc,
      // Service Connect: web reaches the API, and the API and workers reach clamd, by name inside the
      // cluster (T-702 decision 9). An HTTP namespace needs no DNS records and no hosted zone.
      defaultCloudMapNamespace: {
        name: SERVICE_NAMESPACE,
        type: servicediscovery.NamespaceType.HTTP,
        useForServiceConnect: true,
      },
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
        resources: [`${forService(this.logGroups, service).logGroupArn}:*`],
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

  private createTaskRoles(assumedBy: iam.IPrincipal, props: ComputeProps): ServiceMap<iam.Role> {
    const { keys, buckets } = props;
    const { account, region } = Stack.of(this);
    const objectRw = ['s3:GetObject', 's3:GetObjectVersion', 's3:PutObject', 's3:DeleteObject'];
    const dbConnect = (...logins: string[]): iam.PolicyStatement =>
      new iam.PolicyStatement({
        sid: 'RdsIamAuth',
        actions: ['rds-db:connect'],
        resources: logins.map(
          (login) =>
            `arn:aws:rds-db:${region}:${account}:dbuser:${props.dbInstanceResourceId}/${login}`,
        ),
      });

    const api = this.mkTaskRole(
      'Api',
      assumedBy,
      'API task: documents, practice audio, envelope keys',
    );
    api.addToPolicy(dbConnect(DB_LOGIN_BY_SERVICE.api));
    api.addToPolicy(
      new iam.PolicyStatement({
        actions: objectRw,
        resources: [buckets.documents.arnForObjects('*'), buckets.practiceAudio.arnForObjects('*')],
      }),
    );
    // T-716: the API only presigns a PUT into quarantine and HEADs it. Deleting, scanning and moving
    // uploads belong to the workers, and review/ (infected copies) is not readable from here.
    api.addToPolicy(
      new iam.PolicyStatement({
        sid: 'QuarantineUploadOnly',
        actions: ['s3:GetObject', 's3:PutObject'],
        resources: [buckets.quarantine.arnForObjects('users/*')],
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

    // Experience notes (T-741 D4): the API receives the words, so it makes the note's key and opens
    // it to show the draft back. Only purpose experience_note; it still cannot make an import key.
    api.addToPolicy(
      new iam.PolicyStatement({
        sid: 'NoteKeyMintAndOpen',
        actions: ['kms:GenerateDataKey', 'kms:Decrypt'],
        resources: [keys.importKey.keyArn],
        conditions: noteKeyContext,
      }),
    );

    // T-969 D5: a person's own press of Send makes a fresh key for the copy. The API never opens one.
    api.addToPolicy(
      new iam.PolicyStatement({
        sid: 'SharedCopyKeys',
        actions: ['kms:GenerateDataKey'],
        resources: [keys.sharedCopies.keyArn],
        conditions: sharedCopyContext,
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

    // Device tokens (T-890): the API alone signs, ES256 over a digest only. Every published key, not
    // just the current one, because during a rotation's deploy the old tasks still sign with the old.
    const tokenKeys = keys.tokenSigning.published.map((k) => k.keyArn);
    api.addToPolicy(
      new iam.PolicyStatement({
        sid: 'DeviceTokenSign',
        actions: ['kms:Sign'],
        resources: tokenKeys,
        conditions: {
          StringEquals: {
            'kms:SigningAlgorithm': 'ECDSA_SHA_256',
            'kms:MessageType': 'DIGEST',
          },
        },
      }),
    );
    api.addToPolicy(
      new iam.PolicyStatement({
        sid: 'DeviceTokenPublicKeys',
        actions: ['kms:GetPublicKey'],
        resources: tokenKeys,
      }),
    );

    // Workers get the objects key only, and only through S3 for their buckets.
    const workers = this.mkTaskRole(
      'Workers',
      assumedBy,
      'Workers: traces, documents (read and write), resume sandbox; no user keys, no Gmail tokens',
    );
    workers.addToPolicy(dbConnect(DB_LOGIN_BY_SERVICE.workers));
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
    workers.addToPolicy(
      this.s3KeyUse(keys.objects, [buckets.traces, buckets.documents, buckets.quarantine]),
    );
    this.addScanAccess(workers, buckets);
    // Audit export (CO-20, TM-OBS-02): put-only into the Object Lock bucket, under its own key. No
    // get, list, delete or retention change (the bucket policy denies those to everyone as well),
    // and no Decrypt: one plain PUT per object, so no multipart upload that would need it.
    workers.addToPolicy(
      new iam.PolicyStatement({
        sid: 'AuditExportPut',
        actions: ['s3:PutObject'],
        resources: [
          buckets.auditExport.arnForObjects('audit/*'),
          buckets.auditExport.arnForObjects('staff-audit/*'),
        ],
      }),
    );
    workers.addToPolicy(
      new iam.PolicyStatement({
        sid: 'AuditExportKeyUse',
        actions: ['kms:GenerateDataKey', 'kms:Encrypt'],
        resources: [keys.auditExport.keyArn],
        conditions: {
          StringEquals: { 'kms:ViaService': `s3.${Stack.of(this).region}.amazonaws.com` },
          StringLike: { 'kms:EncryptionContext:aws:s3:arn': [buckets.auditExport.bucketArn] },
        },
      }),
    );
    // No credentials-key statement here (CO-18, TM-INB-01): Gmail tokens open only in GmailWorkers.

    // Resume import (T-203): a fresh staging key per import, never a user DEK (ADR-0026 amendment).
    workers.addToPolicy(
      new iam.PolicyStatement({
        sid: 'ImportStagingKeys',
        actions: ['kms:GenerateDataKey', 'kms:Decrypt'],
        resources: [keys.importKey.keyArn],
        conditions: importKeyContext,
      }),
    );

    // Experience notes (T-741 D4): the worker only opens a note's key, to write what it read.
    workers.addToPolicy(
      new iam.PolicyStatement({
        sid: 'NoteKeyOpen',
        actions: ['kms:Decrypt'],
        resources: [keys.importKey.keyArn],
        conditions: noteKeyContext,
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

    const privacyWorkers = this.createPrivacyWorkersRole(
      assumedBy,
      props,
      dbConnect(DB_LOGIN_BY_SERVICE.privacyWorkers),
    );

    // Gmail workers (CO-18, TM-INB-01): mailbox sync, undo, disconnect and the poll. The only role
    // that opens a Gmail token in normal operation; no bucket, no other key, no user DEK. The mail
    // classifier reaches the model through the gateway with the API key secret, not through AWS.
    // Built only where Gmail is configured, like the service itself.
    const gmailWorkers =
      props.config.services.gmail === undefined
        ? undefined
        : this.mkTaskRole(
            'GmailWorkers',
            assumedBy,
            'Gmail workers: mailbox sync, undo, disconnect; opens Gmail refresh tokens only',
          );
    gmailWorkers?.addToPolicy(dbConnect(DB_LOGIN_BY_SERVICE.gmailWorkers));
    gmailWorkers?.addToPolicy(
      new iam.PolicyStatement({
        sid: 'GmailTokenOpen',
        actions: ['kms:Decrypt'],
        resources: [keys.credentials.keyArn],
        conditions: gmailTokenContext,
      }),
    );

    // Crawl workers (T-950): the board crawl's lane loops. The database login and, through the
    // platform stack, the crawl budget cache; no bucket, no KMS statement of any kind (no data key,
    // no credentials key), no function, no secret beyond its execution role's `crawl-key-secret`.
    const crawlWorkers = this.mkTaskRole(
      'CrawlWorkers',
      assumedBy,
      'Crawl workers: board crawl lanes; database login and crawl budget cache only, no key or bucket',
    );
    crawlWorkers.addToPolicy(dbConnect(DB_LOGIN_BY_SERVICE.crawlWorkers));

    // The web app reaches the API only; it holds no AWS permission at all (T-702 5.1).
    const web = this.mkTaskRole(
      'Web',
      assumedBy,
      'Web: thin client of the API; no AWS permissions',
    );
    // The admin console reaches the database as the support login and nothing else in AWS here: its
    // break-glass invoke is `ConsoleRole`, attached by the services stack only once CO-15 is live.
    const admin = this.mkTaskRole(
      'Admin',
      assumedBy,
      'Admin console: support database login only; break-glass invoke is added when live (CO-15)',
    );
    admin.addToPolicy(dbConnect(DB_LOGIN_BY_SERVICE.admin));
    // ClamAV makes outbound signature fetches only (freshclam); it needs no AWS permission.
    const scanner = this.mkTaskRole('Scanner', assumedBy, 'ClamAV scanner: no AWS permissions');
    // T-965 part 5: the employer API connects as the employer login and nothing else in AWS (its
    // cache connect is added by the platform stack, as for the API); the employer web has nothing.
    const employer = props.config.services.employer !== undefined;
    const employerApi = employer
      ? this.mkTaskRole(
          'EmployerApi',
          assumedBy,
          'Employer API: employer database login only; no bucket, key or candidate secret',
        )
      : undefined;
    employerApi?.addToPolicy(dbConnect(DB_LOGIN_BY_SERVICE.employerApi));
    const employerWeb = employer
      ? this.mkTaskRole(
          'EmployerWeb',
          assumedBy,
          'Employer web: thin client of the employer API; no AWS permissions',
        )
      : undefined;
    // T-968: fetches pages of claimed domains, so it holds its two database logins and nothing else.
    const employerWorker = employer
      ? this.mkTaskRole(
          'EmployerWorker',
          assumedBy,
          'Employer worker: listing and verifier database logins only; no bucket, key or secret',
        )
      : undefined;
    employerWorker?.addToPolicy(
      dbConnect(EMPLOYER_WORKER_LOGINS.listing, EMPLOYER_WORKER_LOGINS.verifier),
    );
    for (const role of [
      api,
      workers,
      privacyWorkers,
      gmailWorkers,
      crawlWorkers,
      web,
      admin,
      scanner,
      employerApi,
      employerWeb,
      employerWorker,
    ])
      role?.addToPolicy(this.denyLogTampering(props));
    return {
      api,
      workers,
      privacyWorkers,
      ...(gmailWorkers === undefined ? {} : { gmailWorkers }),
      crawlWorkers,
      web,
      admin,
      scanner,
      ...(employerApi === undefined || employerWeb === undefined || employerWorker === undefined
        ? {}
        : { employerApi, employerWeb, employerWorker }),
    };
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
   * files.scan (T-716): stream the pinned version from quarantine, copy clean files to documents
   * (re-tagged), copy infected ones under `review/`, delete only the scanned version. Nothing here
   * can read `review/` back or delete a current object without naming its version.
   */
  private addScanAccess(role: iam.Role, buckets: ComputeProps['buckets']): void {
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'ScanQuarantineVersions',
        actions: ['s3:GetObject', 's3:GetObjectVersion', 's3:DeleteObjectVersion'],
        resources: [buckets.quarantine.arnForObjects('users/*')],
      }),
    );
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'ScanReviewWrite',
        actions: ['s3:PutObject'],
        resources: [buckets.quarantine.arnForObjects('review/*')],
      }),
    );
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'CleanCopyTag',
        actions: ['s3:PutObjectTagging'],
        resources: [buckets.documents.arnForObjects('users/*')],
      }),
    );
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'ScanListVersions',
        actions: ['s3:ListBucketVersions'],
        resources: [buckets.quarantine.bucketArn],
        conditions: { StringLike: { 's3:prefix': ['users/*'] } },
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
      'Privacy workers: data export, export cleanup, account deletion, in-app sends; user key unwrap',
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
    // T-969: a fresh key for each copy it sends. It never opens one again.
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'SharedCopyKeys',
        actions: ['kms:GenerateDataKey'],
        resources: [keys.sharedCopies.keyArn],
        conditions: sharedCopyContext,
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
    this.addGuestFiles(role, buckets);
    this.addSharedFiles(role, buckets.documents);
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

  /** T-863 D4: the visitor sweep erases every version under `guests/`, and lists only there. */
  private addGuestFiles(role: iam.Role, buckets: ComputeProps['buckets']): void {
    const guestBuckets = [buckets.documents, buckets.quarantine];
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'GuestFilesDelete',
        actions: ['s3:DeleteObject', 's3:DeleteObjectVersion'],
        resources: guestBuckets.map((b) => b.arnForObjects(`${GUEST_OBJECT_PREFIX}*`)),
      }),
    );
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'GuestFilesListVersions',
        actions: ['s3:ListBucketVersions'],
        resources: guestBuckets.map((b) => b.bucketArn),
        conditions: { StringLike: { 's3:prefix': `${GUEST_OBJECT_PREFIX}*` } },
      }),
    );
  }

  /** T-969: the daily sweep of shared copies erases files no copy names, under `shared/` only. */
  private addSharedFiles(role: iam.Role, documents: s3.IBucket): void {
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'SharedFilesDelete',
        actions: ['s3:DeleteObject', 's3:DeleteObjectVersion'],
        resources: [documents.arnForObjects(`${SHARED_OBJECT_PREFIX}*`)],
      }),
    );
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'SharedFilesListVersions',
        actions: ['s3:ListBucketVersions'],
        resources: [documents.bucketArn],
        conditions: { StringLike: { 's3:prefix': `${SHARED_OBJECT_PREFIX}*` } },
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

  private createSecurityGroups(
    vpc: ec2.IVpc,
    gmail: boolean,
    employer: boolean,
  ): ServiceMap<ec2.SecurityGroup> {
    const mkSg = (name: string, description: string): ec2.SecurityGroup =>
      new ec2.SecurityGroup(this, `${name}Sg`, { vpc, description, allowAllOutbound: false });
    const sgs = {
      api: mkSg('Api', 'API tasks: ingress from the load balancer only'),
      workers: mkSg('Workers', 'Workers: no ingress'),
      privacyWorkers: mkSg('PrivacyWorkers', 'Privacy workers: no ingress'),
      ...(gmail ? { gmailWorkers: mkSg('GmailWorkers', 'Gmail workers: no ingress') } : {}),
      crawlWorkers: mkSg('CrawlWorkers', 'Crawl workers: no ingress'),
      web: mkSg('Web', 'Web tasks: ingress from the load balancer only'),
      admin: mkSg('Admin', 'Admin console: ingress from the internal load balancer only'),
      scanner: mkSg('Scanner', 'ClamAV: ingress from the services that scan, on 3310 only'),
      ...(employer
        ? {
            employerApi: mkSg('EmployerApi', 'Employer API: ingress from the employer web only'),
            employerWeb: mkSg('EmployerWeb', 'Employer web: ingress from the load balancer only'),
            employerWorker: mkSg('EmployerWorker', 'Employer worker: no ingress'),
          }
        : {}),
    };
    // Egress: HTTPS out (AWS endpoints, Anthropic, Voyage, WorkOS, ATS pages, the signature mirror).
    // TODO(T-409): per-service egress allowlists and crawler egress through a
    // proxy / AWS Network Firewall (T-005 S3); security groups cannot filter by domain.
    for (const sg of Object.values(sgs))
      sg.addEgressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(443), 'HTTPS egress');
    return sgs;
  }

  /**
   * The migrate task (T-702 section 7): the api image's `migrate.js`, run once before every deploy as
   * `autopilot_migrator_login`. Own roles, so a service role never holds the migrator's database login
   * and the migrator never holds a service's secrets or buckets (it has none).
   */
  private createMigrate(
    ecsTasks: iam.IPrincipal,
    props: ComputeProps,
    removalPolicy: RemovalPolicy,
  ): Compute['migrate'] {
    const { account, region } = Stack.of(this);
    const logGroup = new logs.LogGroup(this, 'MigrateLogs', {
      logGroupName: migrateLogGroupName(this.envName),
      retention: logs.RetentionDays.THREE_MONTHS,
      encryptionKey: props.keys.telemetry,
      removalPolicy,
    });
    const executionRole = new iam.Role(this, 'MigrateExecutionRole', {
      roleName: migrateExecutionRoleName(this.envName),
      assumedBy: ecsTasks,
      description: 'ECS task execution (migrate): image pull and logs only',
    });
    executionRole.addToPolicy(
      new iam.PolicyStatement({ actions: ['ecr:GetAuthorizationToken'], resources: ['*'] }),
    );
    executionRole.addToPolicy(
      new iam.PolicyStatement({
        actions: [
          'ecr:BatchCheckLayerAvailability',
          'ecr:GetDownloadUrlForLayer',
          'ecr:BatchGetImage',
        ],
        resources: [`arn:aws:ecr:${region}:${account}:repository/autopilot/api`],
      }),
    );
    executionRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
        resources: [`${logGroup.logGroupArn}:*`],
      }),
    );
    const taskRole = this.mkTaskRole(
      'Migrate',
      ecsTasks,
      'Migrate task: database login as the migrator only; no buckets, keys or secrets',
    );
    taskRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'RdsIamAuth',
        actions: ['rds-db:connect'],
        resources: [
          `arn:aws:rds-db:${region}:${account}:dbuser:${props.dbInstanceResourceId}/${MIGRATOR_LOGIN}`,
        ],
      }),
    );
    taskRole.addToPolicy(this.denyLogTampering(props));
    const securityGroup = new ec2.SecurityGroup(this, 'MigrateSg', {
      vpc: props.vpc,
      description: 'Migrate task: no ingress; Postgres and the AWS APIs it signs tokens for',
      allowAllOutbound: false,
    });
    // The signer is local (SigV4 over the task role's credentials); the task needs the ECS credential
    // endpoint and the ECR pull path, so HTTPS egress stays open as for every other service.
    securityGroup.addEgressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(443), 'HTTPS egress');
    return { executionRole, taskRole, logGroup, securityGroup };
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
