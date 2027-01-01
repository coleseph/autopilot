/**
 * Boot configuration of the mail service (T-1014 part 3). Its own schema and not one more role in
 * runtime/config.ts: this process has no outbox, no workflows, no bucket of ours and no Google
 * setting, and a setting it does not know is a setting it cannot use.
 */
import {
  DeployEnv,
  deploymentIssues,
  hasValue,
  isLocalEnv,
  parseBootEnv,
  requiredOutsideLocal,
  type Issue,
  type RawEnv,
} from '@autopilot/config';
import { z } from 'zod';

const MailBootSchema = z.object({
  ENV: DeployEnv.default('dev'),
  AUTOPILOT_ENV: DeployEnv.optional(),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  METRICS_EXPORT: z.enum(['emf', 'none']).optional(),
  SERVICE_VERSION: z.string().max(64).default('dev'),
  HEALTH_HOST: z.string().default('127.0.0.1'),
  HEALTH_PORT: z.coerce.number().int().min(0).max(65535).default(8081),

  DATABASE_URL: z.url(),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),
  DB_IAM_AUTH: z.literal('1').optional(),
  DB_SSL_CA_FILE: z.string().min(1).optional(),
  AWS_REGION: z
    .string()
    .regex(/^[a-z]{2}(-[a-z]+)+-\d$/)
    .optional(),

  JOB_MAIL_DOMAIN: z.string().regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/),
  JOB_MAIL_BUCKET: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/),
  JOB_MAIL_QUEUE_URL: z.url(),
  /** T-1015: the bucket and key of the 7-day readable copies; a copy is made only when the switch is `1`. */
  JOB_MAIL_COPY_BUCKET: z
    .string()
    .regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/)
    .optional(),
  JOB_MAIL_COPY_KEY_ID: z.string().min(1).max(2048).optional(),
  /** T-1017: the key that seals Gmail's confirmation code (alias job-mail-setup). Without it the code is dropped. */
  JOB_MAIL_SETUP_KEY_ID: z.string().min(1).max(2048).optional(),
  JOB_MAIL_COPIES: z.literal('1').optional(),
  /** The key behind the address hashes, the same text the gate reads. It can never change. */
  JOB_MAIL_ADDRESS_KEY: z.string().min(43).max(512),
  /** Hashes of messages and senders; replaceable, unlike the address key (T-1017). */
  JOB_MAIL_MESSAGE_KEY: z.string().min(43).max(512),

  /** T-1016: the text versions. The sorter makes them only when both are set. */
  FWD_FROM: z.email().optional(),
  JOB_MAIL_TRIP_KEY: z.string().min(43).max(512).optional(),
  PRODUCT_NAME: z.string().min(1).max(40).default('Autopilot'),

  LLM_MODE: z.enum(['replay', 'live']).optional(),
  LLM_ALLOW_LIVE: z.literal('1').optional(),
  /** The most the product may spend on models in one UTC day (T-980 D4), as the workers have it. */
  LLM_DAILY_CEILING_USD: z.coerce.number().positive().max(1_000).optional(),
  CI: z.string().optional(),
  ANTHROPIC_API_KEY: z.string().min(20).optional(),
  LLM_REPLAY_DIR: z.string().default('fixtures/llm-replay'),
});
export type MailBootConfig = Readonly<z.output<typeof MailBootSchema>>;

const LOGIN = 'autopilot_mail_login';

function crossChecks(raw: RawEnv, cfg: MailBootConfig): Issue[] {
  const issues: Issue[] = [
    ...deploymentIssues(cfg.ENV, cfg.AUTOPILOT_ENV),
    ...requiredOutsideLocal(cfg.ENV, raw, [
      'AWS_REGION',
      'DB_IAM_AUTH',
      'LLM_MODE',
      'ANTHROPIC_API_KEY',
    ]),
  ];
  if (!isLocalEnv(cfg.ENV)) {
    if (new URL(cfg.DATABASE_URL).username !== LOGIN)
      issues.push({ path: 'DATABASE_URL', message: `must name ${LOGIN}` });
    if (cfg.LLM_MODE !== undefined && cfg.LLM_MODE !== 'live')
      issues.push({ path: 'LLM_MODE', message: 'must be live outside dev and test' });
  }
  if ((cfg.FWD_FROM === undefined) !== (cfg.JOB_MAIL_TRIP_KEY === undefined))
    issues.push({
      path: 'FWD_FROM',
      message: 'FWD_FROM and JOB_MAIL_TRIP_KEY are set together or not at all',
    });
  if (cfg.JOB_MAIL_COPIES === '1')
    for (const k of ['JOB_MAIL_COPY_BUCKET', 'JOB_MAIL_COPY_KEY_ID'])
      if (!hasValue(raw, k))
        issues.push({ path: k, message: 'is required when JOB_MAIL_COPIES=1' });
  if (cfg.LLM_MODE === 'live')
    for (const k of ['LLM_ALLOW_LIVE', 'LLM_DAILY_CEILING_USD', 'ANTHROPIC_API_KEY'])
      if (!hasValue(raw, k)) issues.push({ path: k, message: 'is required when LLM_MODE=live' });
  return issues;
}

/** Validates the whole environment; throws ConfigError naming variables only. */
export const loadMailConfig = (env: RawEnv): MailBootConfig =>
  parseBootEnv(MailBootSchema, env, crossChecks);
