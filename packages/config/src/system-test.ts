/**
 * T-728: settings that exist only so the full-stack system test can run every process on one
 * machine. Each is refused outside dev and test, and also in any process that looks deployed:
 * ENV defaults to `dev`, so a task definition that loses its ENV must still refuse them.
 */
import { z } from 'zod';
import { hasValue, isLocalEnv, type Deploy, type Issue, type RawEnv } from './boot.js';
import { ConfigError } from './env.js';

export const SYSTEM_TEST_KEYS = [
  'FIXTURE_NETWORK_ORIGIN',
  'DEV_OBJECT_DIR',
  'RESUME_EXTRACT_LOCAL',
  'SCHEDULE_SCALE',
] as const;

/** Variables that only a deployed runtime sets (ECS agent, Lambda/ECS execution environment). */
export const DEPLOYED_MARKERS = [
  'ECS_CONTAINER_METADATA_URI',
  'ECS_CONTAINER_METADATA_URI_V4',
  'AWS_EXECUTION_ENV',
] as const;

/** True when the process environment shows a deployed runtime or a production build. */
export function looksDeployed(env: RawEnv): boolean {
  return env['NODE_ENV'] === 'production' || DEPLOYED_MARKERS.some((k) => hasValue(env, k));
}

/**
 * One issue per system-test setting that is set where it must not be. `env` is the whole process
 * environment (not only the schema's keys), so the deployed markers are visible.
 */
export function systemTestIssues(deploy: Deploy, env: RawEnv): Issue[] {
  const issues: Issue[] = [];
  for (const key of SYSTEM_TEST_KEYS) {
    if (!hasValue(env, key)) continue;
    if (!isLocalEnv(deploy)) issues.push({ path: key, message: 'is dev and test only' });
    else if (looksDeployed(env))
      issues.push({ path: key, message: 'is refused in a deployed process' });
  }
  return issues;
}

/** Throws ConfigError (names only) when systemTestIssues finds any; each process entry calls it. */
export function refuseSystemTestLeaks(deploy: Deploy, env: RawEnv): void {
  const issues = systemTestIssues(deploy, env);
  if (issues.length > 0) throw new ConfigError(issues);
}

/**
 * FIXTURE_NETWORK_ORIGIN: `http://127.0.0.1:<port>` or `http://[::1]:<port>`, nothing else. A name
 * such as `localhost` can resolve off the machine, so only literal loopback addresses pass.
 */
export const FixtureNetworkOrigin = z
  .string()
  .regex(/^http:\/\/(127\.0\.0\.1|\[::1\]):([1-9]\d{0,4})$/)
  .refine((s) => Number(s.slice(s.lastIndexOf(':') + 1)) <= 65535)
  .transform((s) => new URL(s).origin);

/** SCHEDULE_SCALE: divides scheduler periods (only periods) by this factor. */
export const ScheduleScale = z.coerce.number().int().min(1).max(3600);

/** RESUME_EXTRACT_LOCAL: the literal `1`. */
export const LocalFlag = z.literal('1');
