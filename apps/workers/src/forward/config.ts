/**
 * Boot configuration of the forwarder (T-1016 section 9). Its own schema, like the mail service: it
 * has no model, no outbox and no address key. It reads the object bucket, sends with one identity, and
 * takes SES's events from one queue.
 */
import {
  DeployEnv,
  deploymentIssues,
  isLocalEnv,
  parseBootEnv,
  requiredOutsideLocal,
  type Issue,
  type RawEnv,
} from '@autopilot/config';
import { z } from 'zod';

const ForwardBootSchema = z.object({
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

  /** The product's name in the `From` of a forward. */
  PRODUCT_NAME: z.string().min(1).max(40).default('Autopilot'),
  /** Our domains: a forward never goes to one, and a Reply-To on one is dropped. */
  JOB_MAIL_DOMAIN: z.string().regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/),
  JOB_MAIL_BUCKET: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/),
  /** `replies@fwd.<mail domain>`, the one identity this service may send from. */
  FWD_FROM: z.email(),
  FWD_CONFIGURATION_SET: z.string().min(1).max(64),
  FWD_TENANT: z.string().min(1).max(64).optional(),
  /** SES's events (`Send`, `Delivery`, ...), through a topic into this queue. */
  FWD_EVENT_QUEUE_URL: z.url(),
  /** The mark on a forward (section 7, loops) and the hash of the mailbox. Not the address key. */
  JOB_MAIL_TRIP_KEY: z.string().min(43).max(512),
  /** Operator flag for the dev-account trial of the bounce (T-1016 section 8): outside prod a bounce goes to a stranger, so none is sent without it. */
  FWD_BOUNCE_TRIAL: z.enum(['1']).optional(),
  /** Outside prod only (T-717): without a match, nothing is sent. */
  NOTIFY_ALLOW_EMAILS: z.string().max(2000).optional(),
});
export type ForwardBootConfig = Readonly<z.output<typeof ForwardBootSchema>>;

const LOGIN = 'autopilot_forward_login';

function crossChecks(raw: RawEnv, cfg: ForwardBootConfig): Issue[] {
  const issues: Issue[] = [
    ...deploymentIssues(cfg.ENV, cfg.AUTOPILOT_ENV),
    ...requiredOutsideLocal(cfg.ENV, raw, ['AWS_REGION', 'DB_IAM_AUTH', 'FWD_TENANT']),
  ];
  if (!isLocalEnv(cfg.ENV) && new URL(cfg.DATABASE_URL).username !== LOGIN)
    issues.push({ path: 'DATABASE_URL', message: `must name ${LOGIN}` });
  const host = cfg.FWD_FROM.slice(cfg.FWD_FROM.indexOf('@') + 1).toLowerCase();
  if (!host.endsWith(`.${cfg.JOB_MAIL_DOMAIN}`))
    issues.push({ path: 'FWD_FROM', message: 'must be on a subdomain of JOB_MAIL_DOMAIN' });
  return issues;
}

/** Validates the whole environment; throws ConfigError naming variables only. */
export const loadForwardConfig = (env: RawEnv): ForwardBootConfig =>
  parseBootEnv(ForwardBootSchema, env, crossChecks);
