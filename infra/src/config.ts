import { gmailMayBeOffered } from './gmail-offer.js';

/**
 * Per-environment settings. Account ids are never committed: they come from
 * CDK context (`-c devAccount=...`) or the environment (CDK_DEV_ACCOUNT), so a
 * synth without them still works for tests and policy scans.
 */
import { jobMailDomainOf } from './job-mail-domain.js';

/**
 * T-759 AC 7: what the monthly budget of an environment is raised by for each zone of the runner
 * network it builds, and only where the lane is deployed. One zone with nothing running is priced
 * at about $390 a month from the synthesized stack (firewall endpoint 288, NAT gateway 33,
 * interface endpoints 37, the attempt API's load balancers 33; infra/test/cost-floor.ts). The
 * budget rule of T-981 wants the 80% warning a quarter above the priced floor, which gives 610;
 * rounded up. The plan's first estimate was $375 without the load balancers.
 */
export const RUNNER_ZONE_BUDGET_USD = 625;

export type EnvName = 'dev' | 'staging' | 'prod';

/** Promotion order (T-702 4c): an image reaches each environment only after the one before it. */
export const PROMOTION_ORDER: readonly EnvName[] = ['dev', 'staging', 'prod'];

export interface EnvConfig {
  readonly name: EnvName;
  /** US regions only (ADR-0016). */
  readonly region: string;
  readonly account: string | undefined;
  readonly vpcCidr: string;
  /** Fixed AZ names so synth never needs an account lookup (CI synths without credentials). */
  readonly availabilityZones: string[];
  readonly natGateways: number;
  /**
   * T-981: how many zones the six interface endpoints that services use are placed in, and how many
   * the three that only the break-glass machine uses (Session Manager). An interface endpoint costs
   * the same in every zone, and the other zones reach it across the VPC.
   */
  readonly endpointZones: { readonly services: number; readonly breakGlass: number };
  readonly db: {
    readonly instanceClass: string;
    readonly allocatedStorageGiB: number;
    readonly maxAllocatedStorageGiB: number;
    readonly multiAz: boolean;
    readonly backupRetentionDays: number;
    readonly deletionProtection: boolean;
  };
  /** Shared Valkey store limits (T-709): a cap on cost, not a sizing target. */
  readonly cache: { readonly maxDataGiB: number; readonly maxEcpuPerSecond: number };
  /** Monthly cost budget in USD; alarms at 80% actual and 100% forecast. */
  readonly monthlyBudgetUsd: number;
  /**
   * The most the product may spend on models in one UTC day (T-980 D4), cut into the people,
   * background and visitor pots. Money: only cole changes it (docs/runbooks/capacity.md).
   */
  readonly llmDailyCeilingUsd: number;
  /**
   * T-981 (Security): the budget that sets the daily limit of the model spend alarm
   * (`llm-budget-burn`). It is its own number so that raising `monthlyBudgetUsd` for fixed
   * infrastructure cost never loosens the alarm for runaway model spend.
   */
  readonly llmMonthlyBudgetUsd: number;
  /** Optional ACM certificate for the public HTTPS listener. */
  readonly certificateArn: string | undefined;
  /** Optional email for budget alarms (confirmed by the recipient). */
  readonly alertEmail: string | undefined;
  /** Object Lock on log buckets: governance in dev (admins can lift it), compliance in prod. */
  readonly logLock: { readonly mode: 'governance' | 'compliance'; readonly days: number };
  /** Retain stateful resources on stack deletion. */
  readonly retainData: boolean;
  /**
   * Private URL of the attempt API for the Auto runner (T-409 part 3). Unset means the runner
   * task is not deployed: it waits for the private endpoint (part 3b), so a public listener
   * never has to carry `/v1/internal/auto-attempt/*`.
   */
  readonly autoRunnerApiUrl: string | undefined;
  /** ACM certificate (for the host in `autoRunnerApiUrl`) terminated by the internal attempt ALB. */
  readonly autoRunnerApiCertificateArn: string | undefined;
  /**
   * How many zones the runner network is built in (T-759): 1 until a hiring system opens to
   * everyone, then 3 in prod (docs/runbooks/auto-runner-gate.md). Never more than the
   * environment's own zones. The blocks of three zones are reserved either way.
   */
  readonly autoRunnerZones: number;
  /**
   * The sending domain for email (T-717 part 5), such as `mail.example.com`. Unset means no SES
   * identity is created and the workers keep the memory sender (staging before DNS is ready).
   * Alerts and notices are sent from `notify@<mailDomain>`; bounces return to `bounce.<mailDomain>`.
   */
  readonly mailDomain: string | undefined;
  /**
   * The domain employers reply to (T-1013 section 9), such as `replies.example`. Unset means nothing
   * of it is built. It is permanent once an address on it was given out, and never the product's
   * domain or the one our notifications come from.
   */
  readonly jobMailDomain: string | undefined;
  /**
   * What the services stack needs beyond the platform (T-702 part 3b). The stack is built only when
   * `domain`, `certificateArn`, `adminCertificateArn` and the WorkOS values are all set, so a synth
   * without them (tests, a fresh account) still works.
   */
  readonly services: ServicesInputs;
}

export interface GmailInputs {
  /** Google OAuth web client id (the secret half is `google-oauth-client`). */
  readonly clientId: string;
  /** Service account Pub/Sub signs push requests as. */
  readonly pushServiceAccount: string;
  /** `projects/<project>/topics/<topic>`: where Gmail publishes mailbox changes. */
  readonly pushTopic: string;
  /** `projects/<project>/subscriptions/<subscription>`: the push subscription to our webhook. */
  readonly pushSubscription: string;
}

/**
 * The employer product (T-965 part 5): its own WorkOS client (D3), served at `employers.<domain>`.
 * Unset means the employer services are not built here; the client id is not a secret.
 */
interface EmployerInputs {
  readonly workosClientId: string;
}

export interface ServicesInputs {
  /** Product domain; `app.<domain>`, `api.<domain>` and `admin.<domain>` are the service hosts. */
  readonly domain: string | undefined;
  /** ACM certificate for the internal admin ALB (`admin.<domain>`). */
  readonly adminCertificateArn: string | undefined;
  readonly workosClientId: string | undefined;
  /** WorkOS organization that holds staff SSO connections (admin sign-in). */
  readonly workosStaffOrgId: string | undefined;
  /** Company email domain staff sign in with. */
  readonly staffEmailDomain: string | undefined;
  /** Comma list of reviewed FIDO2 security-key AAGUIDs; empty means nobody can enrol. */
  readonly hardwareKeyAaguids: string;
  /** T-991: the one staff account that may make sign-up codes. Absent: nobody can. */
  readonly inviteStaffEmail: string | undefined;
  /** `live` once `privacy.breakglass_review` has run green here (CO-15): lets admin invoke the broker. */
  readonly breakglassReview: 'live' | undefined;
  /** Extension redirect URIs the pairing page accepts (comma list). */
  readonly extensionRedirectUris: string | undefined;
  /**
   * The phone app's claimed return links (T-901 T7, T-902), given to the API and the web: a comma
   * list of exact https URLs, or `none`. Prod boot refuses without it, so the choice is explicit.
   */
  readonly mobileRedirectUris: string | undefined;
  /** Apple team id and Android signing-certificate SHA-256 fingerprints for the app-link files. */
  readonly mobileIosTeamId: string | undefined;
  readonly mobileAndroidCertSha256: string | undefined;
  /**
   * Gmail (T-504): the Google OAuth client and the Pub/Sub push settings. All four are set or none, since
   * the API and workers refuse a half-set Gmail group; unset means Gmail is off in this environment.
   */
  readonly gmail: GmailInputs | undefined;
  /** The public VAPID key (87-character base64url); the private half lives in `notify-vapid`. */
  readonly vapidPublicKey: string | undefined;
  /**
   * Android push through Google workload identity federation (T-934): the Firebase project, the
   * provider audience and the service account. All three are set or none; none is a secret.
   */
  readonly fcm: FcmInputs | undefined;
  /** Outside prod the notification senders reach only these: addresses or `@domain`, comma list. */
  readonly notifyAllowEmails: string;
  /** Outside prod, push goes only to subscriptions owned by these user ids, comma list. */
  readonly notifyAllowUserIds: string;
  /** The employer web and API services (T-965 part 5); unset means not built. */
  readonly employer: EmployerInputs | undefined;
}

export const GITHUB_REPO = 'coleseph/autopilot';

/** Retention rules from ADR-0016 and ADR-0017. */
export const RETENTION = {
  traceDays: 30,
  practiceAudioDays: 1,
  accessLogDays: 365,
  appLogDays: 90,
  /**
   * Deletion ledger lock (T-210 3.5): longer than any database backup or PITR window (RDS allows at
   * most 35 days), so a restore can never predate a ledger entry that has already expired.
   */
  deletionLedgerDays: 40,
  /**
   * Audit export lock (CO-20): as long as audit_events is kept in the database (3 years), so the
   * locked copy is never shorter than the table it protects.
   */
  auditExportDays: 1095,
  /** T-936 D7: a release's symbols outlive its store life (a year) with margin. */
  mobileSymbolsDays: 400,
} as const;

const US_REGIONS = new Set(['us-east-1', 'us-east-2', 'us-west-1', 'us-west-2']);

export type Lookup = (key: string) => string | undefined;

export function loadConfig(
  name: EnvName,
  lookup: Lookup,
  gmailOffered: () => boolean = gmailMayBeOffered,
): EnvConfig {
  const region = lookup(`${name}Region`) ?? 'us-east-1';
  if (!US_REGIONS.has(region)) {
    throw new Error(`Region ${region} is not allowed: US regions only (ADR-0016).`);
  }
  const base = {
    name,
    region,
    account: lookup(`${name}Account`),
    certificateArn: lookup(`${name}CertificateArn`),
    alertEmail: lookup(`${name}AlertEmail`),
    autoRunnerApiUrl: lookup(`${name}AutoRunnerApiUrl`),
    autoRunnerApiCertificateArn: lookup(`${name}AutoRunnerApiCertificateArn`),
    mailDomain: mailDomainOf(lookup(`${name}MailDomain`)),
    jobMailDomain: jobMailDomainOf(lookup(`${name}JobMailDomain`), region, {
      Domain: lookup(`${name}Domain`),
      MailDomain: lookup(`${name}MailDomain`),
    }),
    services: {
      domain: lookup(`${name}Domain`),
      adminCertificateArn: lookup(`${name}AdminCertificateArn`),
      workosClientId: lookup(`${name}WorkosClientId`),
      workosStaffOrgId: lookup(`${name}WorkosStaffOrgId`),
      staffEmailDomain: lookup(`${name}StaffEmailDomain`),
      hardwareKeyAaguids: lookup(`${name}HardwareKeyAaguids`) ?? '',
      inviteStaffEmail: lookup(`${name}InviteStaffEmail`),
      breakglassReview:
        lookup(`${name}BreakglassReview`) === 'live' ? ('live' as const) : undefined,
      extensionRedirectUris: lookup(`${name}ExtensionRedirectUris`),
      mobileRedirectUris: lookup(`${name}MobileRedirectUris`),
      mobileIosTeamId: lookup(`${name}MobileIosTeamId`),
      mobileAndroidCertSha256: lookup(`${name}MobileAndroidCertSha256`),
      gmail: gmailOf(lookup, name, gmailOffered),
      vapidPublicKey: vapidPublicKeyOf(lookup(`${name}VapidPublicKey`)),
      fcm: fcmOf(lookup, name),
      notifyAllowEmails: lookup(`${name}NotifyAllowEmails`) ?? '',
      notifyAllowUserIds: lookup(`${name}NotifyAllowUserIds`) ?? '',
      employer: employerOf(
        lookup(`${name}EmployerWorkosClientId`),
        lookup(`${name}WorkosClientId`),
      ),
    },
  };
  const zones = (available: number) => ({
    autoRunnerZones: runnerZonesOf(lookup(`${name}AutoRunnerZones`), name, available),
  });
  /** T-759 AC 7: the budget of an environment counts the runner network where it is deployed. */
  const budget = (withoutRunner: number, available: number): number =>
    base.autoRunnerApiUrl === undefined
      ? withoutRunner
      : withoutRunner + RUNNER_ZONE_BUDGET_USD * zones(available).autoRunnerZones;
  if (name === 'prod') {
    return {
      ...base,
      ...zones(3),
      vpcCidr: '10.20.0.0/16',
      availabilityZones: azs(region, 3),
      natGateways: 3,
      endpointZones: { services: 3, breakGlass: 1 },
      db: {
        instanceClass: 'm7g.large',
        allocatedStorageGiB: 50,
        maxAllocatedStorageGiB: 500,
        multiAz: true,
        backupRetentionDays: 30,
        deletionProtection: true,
      },
      cache: { maxDataGiB: 5, maxEcpuPerSecond: 50_000 },
      monthlyBudgetUsd: budget(1150, 3),
      llmMonthlyBudgetUsd: 1000,
      llmDailyCeilingUsd: 400,
      logLock: { mode: 'compliance', days: 365 },
      retainData: true,
    };
  }
  if (name === 'staging') {
    // Prod's shape at a smaller size, in its own account (T-702 section 9): multi-AZ, data retained,
    // deletion protection on. Log objects use governance mode so a mistake can still be cleaned up.
    return {
      ...base,
      ...zones(2),
      vpcCidr: '10.15.0.0/16',
      availabilityZones: azs(region, 2),
      natGateways: 2,
      endpointZones: { services: 1, breakGlass: 1 },
      db: {
        instanceClass: 't4g.large',
        allocatedStorageGiB: 20,
        maxAllocatedStorageGiB: 100,
        multiAz: true,
        backupRetentionDays: 14,
        deletionProtection: true,
      },
      cache: { maxDataGiB: 1, maxEcpuPerSecond: 5_000 },
      monthlyBudgetUsd: budget(850, 2),
      llmMonthlyBudgetUsd: 300,
      llmDailyCeilingUsd: 25,
      logLock: { mode: 'governance', days: 30 },
      retainData: true,
    };
  }
  return {
    ...base,
    ...zones(2),
    vpcCidr: '10.10.0.0/16',
    availabilityZones: azs(region, 2),
    natGateways: 1,
    endpointZones: { services: 1, breakGlass: 1 },
    db: {
      instanceClass: 't4g.medium',
      allocatedStorageGiB: 20,
      maxAllocatedStorageGiB: 100,
      multiAz: false,
      backupRetentionDays: 7,
      deletionProtection: true,
    },
    cache: { maxDataGiB: 1, maxEcpuPerSecond: 5_000 },
    monthlyBudgetUsd: budget(550, 2),
    llmMonthlyBudgetUsd: 150,
    llmDailyCeilingUsd: 10,
    logLock: { mode: 'governance', days: 30 },
    retainData: false,
  };
}

/** A lowercase domain of at least three labels (the identity is a subdomain, not the apex); else a clear error. */
function mailDomainOf(value: string | undefined): string | undefined {
  if (value === undefined || value === '') return undefined;
  if (!/^(?=.{4,200}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.){2,}[a-z]{2,}$/.test(value)) {
    throw new Error(`MailDomain "${value}" must be a lowercase subdomain such as mail.example.com`);
  }
  return value;
}

/** T-965 D3: the employer WorkOS client is its own, never the candidate one; a typo fails synth. */
function employerOf(
  clientId: string | undefined,
  candidateClientId: string | undefined,
): EmployerInputs | undefined {
  if (clientId === undefined || clientId === '') return undefined;
  if (!/^client_[A-Za-z0-9]{8,64}$/u.test(clientId))
    throw new Error('EmployerWorkosClientId must look like client_<id>');
  if (clientId === candidateClientId)
    throw new Error('EmployerWorkosClientId must be its own WorkOS client, not WorkosClientId');
  return { workosClientId: clientId };
}

/** All four Gmail settings or none; each is shaped like the boot schemas require, so a typo fails synth. */
function gmailOf(lookup: Lookup, name: EnvName, offered: () => boolean): GmailInputs | undefined {
  const values = {
    clientId: lookup(`${name}GmailClientId`) ?? '',
    pushServiceAccount: lookup(`${name}GmailPushServiceAccount`) ?? '',
    pushTopic: lookup(`${name}GmailPushTopic`) ?? '',
    pushSubscription: lookup(`${name}GmailPushSubscription`) ?? '',
  };
  const set = Object.values(values).filter((v) => v !== '').length;
  if (set === 0) return undefined;
  if (name === 'prod' && !offered())
    throw new Error(
      'prod: Gmail is switched off until docs/security/casa/status.json records gmailOffered, the Letter of Validation, the restricted-scope approval and the answer to question 39 (T-1018)',
    );
  if (set < 4) {
    throw new Error(
      `${name}: Gmail needs GmailClientId, GmailPushServiceAccount, GmailPushTopic and GmailPushSubscription together`,
    );
  }
  if (values.clientId.length < 8) throw new Error('GmailClientId looks too short');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/u.test(values.pushServiceAccount))
    throw new Error('GmailPushServiceAccount must be an email address');
  if (!/^projects\/[a-z][a-z0-9-]{4,29}\/topics\/[A-Za-z][\w.~+%-]{2,254}$/u.test(values.pushTopic))
    throw new Error('GmailPushTopic must be projects/<project>/topics/<topic>');
  if (!/^projects\/[^/]+\/subscriptions\/[^/]+$/u.test(values.pushSubscription))
    throw new Error('GmailPushSubscription must be projects/<project>/subscriptions/<name>');
  return values;
}

interface FcmInputs {
  readonly projectId: string;
  readonly audience: string;
  readonly serviceAccount: string;
}

/** All three FCM settings or none; a partial or malformed group fails synth, not a send. */
function fcmOf(lookup: (key: string) => string | undefined, name: string): FcmInputs | undefined {
  const values = {
    projectId: lookup(`${name}FcmProjectId`) ?? '',
    audience: lookup(`${name}FcmAudience`) ?? '',
    serviceAccount: lookup(`${name}FcmServiceAccount`) ?? '',
  };
  const set = Object.values(values).filter((v) => v !== '').length;
  if (set === 0) return undefined;
  if (set !== 3)
    throw new Error('FcmProjectId, FcmAudience and FcmServiceAccount are set together');
  if (!/^[a-z][a-z0-9-]{4,29}$/u.test(values.projectId))
    throw new Error('FcmProjectId must be a Firebase project id');
  if (
    !/^\/\/iam\.googleapis\.com\/projects\/\d+\/locations\/global\/workloadIdentityPools\/[\w-]+\/providers\/[\w-]+$/u.test(
      values.audience,
    )
  )
    throw new Error(
      'FcmAudience must be //iam.googleapis.com/projects/<n>/locations/global/workloadIdentityPools/<pool>/providers/<provider>',
    );
  if (!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/u.test(values.serviceAccount))
    throw new Error('FcmServiceAccount must be a service account email');
  return values;
}

/** 87 base64url characters (an uncompressed P-256 point); a pasted private key or a typo fails synth. */
function vapidPublicKeyOf(value: string | undefined): string | undefined {
  if (value === undefined || value === '') return undefined;
  if (!/^[A-Za-z0-9_-]{87}$/.test(value)) {
    throw new Error('VapidPublicKey must be the 87-character base64url public key');
  }
  return value;
}

/** `<env>AutoRunnerZones`: a whole number from 1 to the environment's zones; unset means 1. */
function runnerZonesOf(raw: string | undefined, name: EnvName, available: number): number {
  if (raw === undefined) return 1;
  const zones = /^[1-3]$/u.test(raw) ? Number(raw) : Number.NaN;
  if (!(zones >= 1 && zones <= available)) {
    throw new Error(
      `${name}AutoRunnerZones must be a whole number from 1 to ${String(available)}, the zones ${name} has.`,
    );
  }
  return zones;
}

function azs(region: string, count: number): string[] {
  return ['a', 'b', 'c'].slice(0, count).map((suffix) => `${region}${suffix}`);
}
