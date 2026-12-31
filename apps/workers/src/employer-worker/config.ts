/**
 * The employer worker's boot configuration (T-968 part 4c, T-966 part 2b). Its own variables, so a
 * deploy that hands it the candidate workers' settings fails to start instead of running with them:
 * - one database address per loop, each naming the login that can become only that loop's role;
 * - the embedding key and no other model key: this process never calls a language model.
 */
import {
  deploymentIssues,
  DeployEnv,
  hasValue,
  isLocalEnv,
  parseBootEnv,
  requiredOutsideLocal,
  type Issue,
  type RawEnv,
} from '@autopilot/config';
import { z } from 'zod';

const LOGINS = {
  LISTING_DATABASE_URL: 'autopilot_listing_login',
  VERIFIER_DATABASE_URL: 'autopilot_verifier_login',
} as const;
/** Settings of other processes. One of them here means the wrong environment was handed over. */
const FOREIGN = ['DATABASE_URL', 'DBOS_DATABASE_URL', 'ANTHROPIC_API_KEY'] as const;

const EmployerWorkerSchema = z.object({
  ENV: DeployEnv.default('dev'),
  AUTOPILOT_ENV: DeployEnv.optional(),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  SERVICE_VERSION: z.string().max(64).default('dev'),
  METRICS_EXPORT: z.enum(['emf', 'none']).optional(),
  LISTING_DATABASE_URL: z.url(),
  VERIFIER_DATABASE_URL: z.url(),
  /** "1": connect with IAM tokens as the two logins and verify TLS against DB_SSL_CA_FILE (T-702). */
  DB_IAM_AUTH: z.literal('1').optional(),
  DB_SSL_CA_FILE: z.string().min(1).optional(),
  AWS_REGION: z
    .string()
    .regex(/^[a-z]{2}(-[a-z]+)+-\d$/)
    .optional(),
  HEALTH_HOST: z.string().default('127.0.0.1'),
  HEALTH_PORT: z.coerce.number().int().min(0).max(65535).default(8082),
  /**
   * "1": published jobs are checked and listed. Unset, only companies are checked and every published
   * job waits. It stays unset in a deploy until a candidate can apply to a listed job in the app (T-969).
   */
  EMPLOYER_LISTING: z.literal('1').optional(),
  /** The candidate site: its /bot page is the contact the verifier's user agent names. */
  WEB_ORIGIN: z.url().default('https://localhost:3000'),
  LLM_MODE: z.enum(['replay', 'live']).optional(),
  LLM_ALLOW_LIVE: z.literal('1').optional(),
  CI: z.string().optional(),
  VOYAGE_API_KEY: z.string().min(20).optional(),
  /** Read only to refuse them. */
  DATABASE_URL: z.string().optional(),
  DBOS_DATABASE_URL: z.string().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
});
export type EmployerWorkerConfig = Readonly<z.output<typeof EmployerWorkerSchema>>;

function crossChecks(raw: RawEnv, cfg: EmployerWorkerConfig): Issue[] {
  const issues: Issue[] = [
    ...deploymentIssues(cfg.ENV, cfg.AUTOPILOT_ENV),
    ...requiredOutsideLocal(cfg.ENV, raw, [
      'DB_IAM_AUTH',
      'AWS_REGION',
      'WEB_ORIGIN',
      ...(cfg.EMPLOYER_LISTING === undefined ? [] : (['LLM_MODE', 'VOYAGE_API_KEY'] as const)),
    ]),
  ];
  for (const [path, login] of Object.entries(LOGINS))
    if (decodeURIComponent(new URL(cfg[path as keyof typeof LOGINS]).username) !== login)
      issues.push({ path, message: `must connect as ${login}` });
  for (const path of FOREIGN)
    if (hasValue(raw, path)) issues.push({ path, message: 'belongs to another process' });
  if (cfg.LLM_MODE === 'live')
    for (const path of ['LLM_ALLOW_LIVE', 'VOYAGE_API_KEY'] as const)
      if (cfg[path] === undefined) issues.push({ path, message: 'is required when LLM_MODE=live' });
  if (!isLocalEnv(cfg.ENV)) {
    // Made-up vectors would let every reworded question through, so a deployed check is a real one.
    if (cfg.LLM_MODE !== undefined && cfg.LLM_MODE !== 'live')
      issues.push({ path: 'LLM_MODE', message: 'must be live outside dev and test' });
    if (new URL(cfg.WEB_ORIGIN).protocol !== 'https:')
      issues.push({ path: 'WEB_ORIGIN', message: 'must be https outside dev and test' });
  }
  return issues;
}

/** Throws ConfigError naming variables only, never values. */
export const loadEmployerWorkerConfig = (env: RawEnv): EmployerWorkerConfig =>
  parseBootEnv(EmployerWorkerSchema, env, crossChecks);
