import {
  deploymentIssues,
  DeployEnv,
  hasValue,
  isLocalEnv,
  parseBootEnv,
  withSystemTestRefusal,
  requiredOutsideLocal,
  type Issue,
  type RawEnv,
} from '@autopilot/config';
import { z } from 'zod';

const AAGUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Splits a comma list of https URLs (the FIDO metadata servers). */
export function parseList(raw: string): readonly string[] {
  const list = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '');
  for (const u of list)
    if (!/^https:\/\/[^\s/]+(\/\S*)?$/u.test(u))
      throw new Error(`FIDO_MDS_SERVERS has a bad entry: ${u}`);
  return list;
}

/** Splits a comma list of AAGUIDs; an empty list means no key can be enrolled (fail closed). */
export function parseAaguids(raw: string | undefined): readonly string[] {
  const list = (raw ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s !== '');
  for (const a of list)
    if (!AAGUID.test(a)) throw new Error(`HARDWARE_KEY_AAGUIDS has a bad entry: ${a}`);
  return list;
}

export const ConfigSchema = z.object({
  ENV: z.enum(['dev', 'test', 'staging', 'prod']).default('dev'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(0).max(65535).default(8081),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
  /** The admin origin, e.g. https://admin.example.com. Must be https outside dev and test. */
  ADMIN_ORIGIN: z.url(),
  /** Company email domain staff sign in with, e.g. example.com. */
  STAFF_EMAIL_DOMAIN: z.string().regex(/^[a-z0-9.-]+\.[a-z]{2,}$/),
  /** The WorkOS organization that holds staff SSO connections; any other organization is refused. */
  WORKOS_STAFF_ORG_ID: z.string().min(1),
  WORKOS_CLIENT_ID: z.string().min(1),
  WORKOS_API_KEY: z.string().min(1),
  /** 32+ random bytes, base64. Seals the admin session cookie. */
  SESSION_SECRET: z.string().min(43),
  /** Comma list of reviewed FIDO2 security-key AAGUIDs. Empty: nobody can enrol. */
  HARDWARE_KEY_AAGUIDS: z.string().default(''),
  /** Comma list of FIDO MDS3 servers whose signed BLOB is the source of key metadata. */
  FIDO_MDS_SERVERS: z.string().default('https://mds3.fidoalliance.org/'),
  DATABASE_URL: z.string().min(1),
  /** T-991: the one staff account that may make sign-up codes. Empty: nobody can. */
  INVITE_STAFF_EMAIL: z.string().trim().toLowerCase().default(''),
  /** T-991: the key sign-up codes are hashed with, the same secret the API has. */
  INVITE_CODE_KEY: z.string().min(32).optional(),
});
export type Config = z.infer<typeof ConfigSchema>;

/**
 * Boot configuration (T-701 part 1c): everything the admin process reads. Errors name the variable
 * and the problem only, never a value (shared helpers in @autopilot/config).
 */
export const AdminBootSchema = ConfigSchema.extend({
  AUTOPILOT_ENV: DeployEnv.optional(),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  AWS_REGION: z
    .string()
    .regex(/^[a-z]{2}(-[a-z]+)+-\d$/)
    .optional(),
  /** "1": connect with an IAM token as autopilot_support_login and verify TLS against DB_SSL_CA_FILE (T-702). */
  DB_IAM_AUTH: z.literal('1').optional(),
  DB_SSL_CA_FILE: z.string().min(1).optional(),
  /** The break-glass broker Lambda (T-512). Staging and prod only; absent, the pages answer 404. */
  BREAKGLASS_BROKER_FUNCTION: z
    .string()
    .regex(/^[A-Za-z0-9:_-]{1,140}$/)
    .optional(),
});
export type AdminBootConfig = Readonly<z.output<typeof AdminBootSchema>>;

function crossChecks(raw: RawEnv, cfg: AdminBootConfig): Issue[] {
  const issues: Issue[] = [
    ...deploymentIssues(cfg.ENV, cfg.AUTOPILOT_ENV),
    ...requiredOutsideLocal(cfg.ENV, raw, ['AWS_REGION', 'BREAKGLASS_BROKER_FUNCTION']),
  ];
  if (!isLocalEnv(cfg.ENV) && !cfg.ADMIN_ORIGIN.startsWith('https://'))
    issues.push({ path: 'ADMIN_ORIGIN', message: 'must be https outside dev and test' });
  if (hasValue(raw, 'DB_IAM_AUTH') && !hasValue(raw, 'AWS_REGION'))
    issues.push({ path: 'AWS_REGION', message: 'is required with DB_IAM_AUTH' });
  if (hasValue(raw, 'BREAKGLASS_BROKER_FUNCTION') && !hasValue(raw, 'AWS_REGION'))
    issues.push({ path: 'AWS_REGION', message: 'is required with BREAKGLASS_BROKER_FUNCTION' });
  try {
    parseAaguids(cfg.HARDWARE_KEY_AAGUIDS);
  } catch {
    issues.push({ path: 'HARDWARE_KEY_AAGUIDS', message: 'is malformed' });
  }
  try {
    if (parseList(cfg.FIDO_MDS_SERVERS).length === 0)
      issues.push({ path: 'FIDO_MDS_SERVERS', message: 'is required' });
  } catch {
    issues.push({ path: 'FIDO_MDS_SERVERS', message: 'is malformed' });
  }
  return issues;
}

/** Validates the whole environment; throws ConfigError naming variables only (AC 3). */
export function loadConfig(env: RawEnv = process.env): AdminBootConfig {
  return withSystemTestRefusal(env, () => parseBootEnv(AdminBootSchema, env, crossChecks));
}
