/**
 * The employer API process's boot configuration (T-965 D6). Its own variables, so a deploy that
 * hands it the candidate process's settings fails to start instead of serving with them:
 * - EMPLOYER_* names for the web origin, the WorkOS client and the session key;
 * - the WorkOS client id and cookie password must differ from the candidate ones when both are
 *   present (D3: a separate client);
 * - DATABASE_URL must name the employer login, `autopilot_employer_login`, which can only become
 *   `autopilot_employer` (D4).
 * Until part 5 builds its infrastructure (shared KV, IAM database auth, the service), the process
 * runs in dev and test only: staging and prod are refused, fail closed.
 */
import { parseBootEnv, type Issue, type RawEnv } from '@autopilot/config';
import { z } from 'zod';

export const EMPLOYER_LOGIN = 'autopilot_employer_login';

export const EmployerBootSchema = z.object({
  ENV: z.enum(['dev', 'test', 'staging', 'prod']).default('dev'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(0).max(65535).default(8090),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  DATABASE_URL: z.url(),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(50).default(5),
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
});
export type EmployerBootConfig = Readonly<z.output<typeof EmployerBootSchema>>;

const WORKOS = [
  'EMPLOYER_WORKOS_API_KEY',
  'EMPLOYER_WORKOS_CLIENT_ID',
  'EMPLOYER_WORKOS_COOKIE_PASSWORD',
] as const;

function crossChecks(_raw: RawEnv, cfg: EmployerBootConfig): Issue[] {
  const issues: Issue[] = [];
  if (cfg.ENV === 'staging' || cfg.ENV === 'prod')
    issues.push({
      path: 'ENV',
      message: 'the employer process runs in dev and test only until T-965 part 5 deploys it',
    });
  if (cfg.EMPLOYER_AUTH_PROVIDER === 'workos')
    for (const k of WORKOS)
      if (cfg[k] === undefined)
        issues.push({ path: k, message: 'is required when EMPLOYER_AUTH_PROVIDER=workos' });
  const same = (a: string | undefined, b: string | undefined) => a !== undefined && a === b;
  if (same(cfg.EMPLOYER_WORKOS_CLIENT_ID, cfg.WORKOS_CLIENT_ID))
    issues.push({ path: 'EMPLOYER_WORKOS_CLIENT_ID', message: 'must be its own WorkOS client' });
  if (same(cfg.EMPLOYER_WORKOS_COOKIE_PASSWORD, cfg.WORKOS_COOKIE_PASSWORD))
    issues.push({ path: 'EMPLOYER_WORKOS_COOKIE_PASSWORD', message: 'must be its own value' });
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
