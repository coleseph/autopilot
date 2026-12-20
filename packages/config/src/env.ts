import { z } from 'zod';

export const ENVIRONMENTS = ['dev', 'test', 'staging', 'prod'] as const;
export type Environment = (typeof ENVIRONMENTS)[number];

/** Switches that must never be on in prod (T-005 S1; ASVS V13.4.2, V15.2.3). */
export const PROD_FORBIDDEN_FLAGS = [
  'DEBUG',
  'TEST_MODE',
  'ENABLE_DEV_ROUTES',
  'ENABLE_FIXTURE_SERVERS',
  'ENABLE_TEST_ROUTES',
] as const;

const boolFlag = z
  .enum(['true', 'false', '1', '0'])
  .default('false')
  .transform((v) => v === 'true' || v === '1');

const schema = z
  .object({
    ENV: z.enum(ENVIRONMENTS),
    DATABASE_URL: z.url(),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    DEBUG: boolFlag,
    TEST_MODE: boolFlag,
    ENABLE_DEV_ROUTES: boolFlag,
    ENABLE_FIXTURE_SERVERS: boolFlag,
    ENABLE_TEST_ROUTES: boolFlag,
    /** T-713: enrichment uses the combined extractJobFacts route. Off until its live eval passes both old routes' gates. */
    ENRICH_COMBINED_ROUTE: boolFlag,
  })
  .superRefine((cfg, ctx) => {
    if (cfg.ENV !== 'prod') return;
    for (const key of PROD_FORBIDDEN_FLAGS) {
      if (cfg[key]) {
        ctx.addIssue({
          code: 'custom',
          path: [key],
          message: `${key} must not be enabled when ENV=prod`,
        });
      }
    }
  });

export type Config = Readonly<z.output<typeof schema>>;

export class ConfigError extends Error {
  readonly issues: readonly { path: string; message: string }[];
  constructor(issues: readonly { path: string; message: string }[]) {
    super(`Invalid configuration: ${issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`);
    this.name = 'ConfigError';
    this.issues = issues;
  }
}

/** Validates an environment map. Messages never include the offending values. */
export function loadConfig(env: Record<string, string | undefined>): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    throw new ConfigError(
      parsed.error.issues.map((i) => ({ path: i.path.join('.') || '(root)', message: i.message })),
    );
  }
  return Object.freeze(parsed.data);
}

let cached: Config | undefined;

/** Loads once per process; later calls return the same frozen object. */
export function getConfig(env: Record<string, string | undefined> = process.env): Config {
  cached ??= loadConfig(env);
  return cached;
}

/** Test helper: clears the cached config. */
export function resetConfigForTests(): void {
  cached = undefined;
}
