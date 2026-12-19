import { EXTENSION_VERSION_PATTERN } from '@autopilot/contracts';
import { z } from 'zod';

export const ConfigSchema = z.object({
  ENV: z.enum(['dev', 'test', 'staging', 'prod']).default('dev'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(0).max(65535).default(8080),
  /** Number of proxy hops to trust: 1 behind the ALB, 0 in dev. Never "true" (T-108 S4). */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
  WEB_ORIGIN: z.url().default('http://localhost:3000'),
  EXTENSION_ORIGIN: z
    .string()
    .regex(/^chrome-extension:\/\/[a-p]{32}$/)
    .optional(),
  /**
   * Incident control (T-510 CO-8): extension builds below this version are refused (403
   * `upgrade_required`) on every bearer request and on token exchange and refresh. Unset: no floor.
   */
  EXTENSION_MIN_VERSION: z.string().regex(EXTENSION_VERSION_PATTERN).optional(),
});
export type Config = z.infer<typeof ConfigSchema>;

/** Read the environment once at startup; throws on invalid config (fail fast). */
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  return ConfigSchema.parse(env);
}
