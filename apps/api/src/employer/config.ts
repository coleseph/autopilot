/**
 * The employer API process's boot configuration (T-965 D6). Its own variables, so a deploy that
 * hands it the candidate process's settings fails to start instead of serving with them:
 * - EMPLOYER_* names for the web origin, the WorkOS client and the session key;
 * - the WorkOS client id and cookie password must differ from the candidate ones when both are
 *   present (D3: a separate client);
 * - DATABASE_URL must name the employer login, `autopilot_employer_login`, which can only become
 *   `autopilot_employer` (D4).
 * In staging and prod (part 5) the process must run as it is deployed, fail closed:
 * - the shared KV store over IAM and TLS (`rediss://`, its own `emp:` cache user), never per-process;
 * - IAM database auth as the employer login;
 * - the real WorkOS provider;
 * - its own client-assertion keys (`EMPLOYER_CLIENT_ASSERTION_KEYS`), so the employer web app can
 *   tell it the visitor's address (T-802). It never shares the candidate web's key.
 */
import { parseBootEnv, VersionedKeys, type Issue, type RawEnv } from '@autopilot/config';
import { z } from 'zod';

const EMPLOYER_LOGIN = 'autopilot_employer_login';

export const EmployerBootSchema = z.object({
  ENV: z.enum(['dev', 'test', 'staging', 'prod']).default('dev'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(0).max(65535).default(8090),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  SERVICE_VERSION: z.string().max(64).default('dev'),
  DATABASE_URL: z.url(),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(50).default(5),
  /** "1": connect with an IAM token as the employer login and verify TLS (T-702). */
  DB_IAM_AUTH: z.literal('1').optional(),
  DB_SSL_CA_FILE: z.string().min(1).optional(),
  AWS_REGION: z
    .string()
    .regex(/^[a-z]{2}(-[a-z]+)+-\d$/)
    .optional(),
  /** The shared store (T-709). Unset means a per-process store: dev and test only. */
  KV_URL: z
    .string()
    .regex(/^rediss?:\/\/[^\s]+$/)
    .optional(),
  KV_KEY_SECRET: z.string().min(32).optional(),
  KV_USER: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,39}$/)
    .optional(),
  KV_CACHE_NAME: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,39}$/)
    .optional(),
  /** Verifies the employer web app's `X-AP-Client` (T-802); the first key is the current one. */
  EMPLOYER_CLIENT_ASSERTION_KEYS: VersionedKeys.optional(),
  EMPLOYER_WEB_ORIGIN: z.url(),
  EMPLOYER_AUTH_PROVIDER: z.enum(['workos', 'fake']).default('workos'),
  EMPLOYER_WORKOS_API_KEY: z.string().min(16).optional(),
  EMPLOYER_WORKOS_CLIENT_ID: z.string().min(8).optional(),
  EMPLOYER_WORKOS_COOKIE_PASSWORD: z.string().min(32).optional(),
  /** HKDF input for the employer context, CSRF and session-reference keys. */
  EMPLOYER_AUTH_KEY: z.string().min(32),
  /** Read only to refuse reuse (D3); the employer process never uses them. */
  WORKOS_CLIENT_ID: z.string().optional(),
  WORKOS_COOKIE_PASSWORD: z.string().optional(),
  AUTH_CSRF_KEY: z.string().optional(),
  AUTH_CONTEXT_KEY: z.string().optional(),
  CLIENT_ASSERTION_KEYS: z.string().optional(),
});
export type EmployerBootConfig = Readonly<z.output<typeof EmployerBootSchema>>;

const WORKOS = [
  'EMPLOYER_WORKOS_API_KEY',
  'EMPLOYER_WORKOS_CLIENT_ID',
  'EMPLOYER_WORKOS_COOKIE_PASSWORD',
] as const;

export const isDeployed = (env: EmployerBootConfig['ENV']): boolean =>
  env === 'staging' || env === 'prod';

/** What a deployed process must have; dev and test may use the local stand-ins. */
function deployedChecks(raw: RawEnv, cfg: EmployerBootConfig): Issue[] {
  if (!isDeployed(cfg.ENV)) return [];
  const issues: Issue[] = [];
  const need = (path: string, message: string) => issues.push({ path, message });
  if (cfg.KV_URL?.startsWith('rediss://') !== true)
    need('KV_URL', 'must be rediss:// (IAM over TLS) outside dev and test');
  for (const k of ['KV_KEY_SECRET', 'KV_USER', 'KV_CACHE_NAME', 'AWS_REGION'] as const)
    if (cfg[k] === undefined) need(k, 'is required outside dev and test');
  if (cfg.DB_IAM_AUTH === undefined) need('DB_IAM_AUTH', 'must be 1 outside dev and test');
  if (cfg.EMPLOYER_AUTH_PROVIDER !== 'workos')
    need('EMPLOYER_AUTH_PROVIDER', 'must be workos outside dev and test');
  if (cfg.EMPLOYER_CLIENT_ASSERTION_KEYS === undefined)
    need('EMPLOYER_CLIENT_ASSERTION_KEYS', 'is required outside dev and test');
  if (new URL(cfg.EMPLOYER_WEB_ORIGIN).protocol !== 'https:')
    need('EMPLOYER_WEB_ORIGIN', 'must be https outside dev and test');
  return issues;
}

/**
 * True when the two key lists hold any key in common, whatever its version label, so a rotation
 * that keeps a candidate key in the employer list is refused too. Unparsable lists are compared
 * as whole strings (the schema refuses a malformed employer list on its own).
 */
function sharesKey(a: string | undefined, b: string | undefined): boolean {
  if (a === undefined || b === undefined || a === '' || b === '') return false;
  const left = VersionedKeys.safeParse(a);
  const right = VersionedKeys.safeParse(b);
  if (!left.success || !right.success) return a === b;
  const seen = new Set(left.data.map((k) => Buffer.from(k.key).toString('hex')));
  return right.data.some((k) => seen.has(Buffer.from(k.key).toString('hex')));
}

function crossChecks(raw: RawEnv, cfg: EmployerBootConfig): Issue[] {
  const issues: Issue[] = deployedChecks(raw, cfg);
  if (cfg.EMPLOYER_AUTH_PROVIDER === 'workos')
    for (const k of WORKOS)
      if (cfg[k] === undefined)
        issues.push({ path: k, message: 'is required when EMPLOYER_AUTH_PROVIDER=workos' });
  const same = (a: string | undefined, b: string | undefined) => a !== undefined && a === b;
  if (same(cfg.EMPLOYER_WORKOS_CLIENT_ID, cfg.WORKOS_CLIENT_ID))
    issues.push({ path: 'EMPLOYER_WORKOS_CLIENT_ID', message: 'must be its own WorkOS client' });
  if (same(cfg.EMPLOYER_WORKOS_COOKIE_PASSWORD, cfg.WORKOS_COOKIE_PASSWORD))
    issues.push({ path: 'EMPLOYER_WORKOS_COOKIE_PASSWORD', message: 'must be its own value' });
  // D3: the candidate web's assertion key signs candidate requests only.
  if (sharesKey(raw.EMPLOYER_CLIENT_ASSERTION_KEYS, raw.CLIENT_ASSERTION_KEYS))
    issues.push({
      path: 'EMPLOYER_CLIENT_ASSERTION_KEYS',
      message: 'must share no key with CLIENT_ASSERTION_KEYS',
    });
  for (const k of ['AUTH_CSRF_KEY', 'AUTH_CONTEXT_KEY'] as const)
    if (same(cfg.EMPLOYER_AUTH_KEY, cfg[k]))
      issues.push({ path: 'EMPLOYER_AUTH_KEY', message: `must not equal ${k}` });
  if (decodeURIComponent(new URL(cfg.DATABASE_URL).username) !== EMPLOYER_LOGIN)
    issues.push({ path: 'DATABASE_URL', message: `must connect as ${EMPLOYER_LOGIN}` });
  return issues;
}

/** Throws ConfigError naming variables only, never values. */
export function loadEmployerBootConfig(env: RawEnv = process.env): EmployerBootConfig {
  return parseBootEnv(EmployerBootSchema, env, crossChecks);
}
