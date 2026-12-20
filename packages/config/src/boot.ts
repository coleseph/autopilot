/**
 * Shared boot-config helpers for every process entry (T-701): the API and both worker roles parse
 * their environment the same way.
 *
 * - Empty strings count as unset, so `FOO=` in a task definition cannot pass as a value.
 * - Messages name the variable and the kind of problem only ("is required", "is malformed" or a
 *   fixed cross-check sentence). A value, or a fragment of one, is never part of an error: zod's own
 *   messages can quote the input, so they are replaced here.
 * - Optional integrations are all-or-nothing groups: a partly set group fails naming the missing
 *   variables, so a typo cannot silently turn an integration off.
 */
import { z } from 'zod';
import { ConfigError } from './env.js';

export type Deploy = 'dev' | 'test' | 'staging' | 'prod';
export const DeployEnv = z.enum(['dev', 'test', 'staging', 'prod']);
export type Issue = { path: string; message: string };
export type RawEnv = Readonly<Record<string, string | undefined>>;

/** Dev and test may use in-process stand-ins; staging and prod never do. */
export const isLocalEnv = (env: Deploy): boolean => env === 'dev' || env === 'test';

/** True when the variable is present and not empty. */
export const hasValue = (raw: RawEnv, key: string): boolean =>
  raw[key] !== undefined && raw[key] !== '';

/**
 * `1:<base64>,2:<base64>`: every retained version of a 32-byte key (rotation keeps the old ones;
 * the highest version is current). Used for contact keys and billing fingerprint keys.
 */
export const VersionedKeys = z
  .string()
  .regex(/^\d{1,4}:[A-Za-z0-9+/]{43}=?(,\d{1,4}:[A-Za-z0-9+/]{43}=?)*$/)
  .transform((raw) =>
    raw.split(',').map((part) => {
      const [v, k] = part.split(':') as [string, string];
      return { version: Number(v), key: new Uint8Array(Buffer.from(k, 'base64')) };
    }),
  );

/**
 * LOCAL_KMS_SEED: 32 random bytes, base64. Lets the local processes of `pnpm dev:stack` derive the
 * same in-process KMS keys (T-701). Dev and test only.
 */
export const LocalKmsSeed = z
  .string()
  .regex(/^[A-Za-z0-9+/]{43}=?$/)
  .transform((raw) => new Uint8Array(Buffer.from(raw, 'base64')));

/** One issue per listed variable that is set outside dev and test. */
export function localOnlyIssues(env: Deploy, raw: RawEnv, keys: readonly string[]): Issue[] {
  if (isLocalEnv(env)) return [];
  return keys
    .filter((k) => hasValue(raw, k))
    .map((k) => ({ path: k, message: 'is dev and test only' }));
}

/** Issues for groups that are set partly. */
export function groupIssues(raw: RawEnv, groups: Readonly<Record<string, readonly string[]>>) {
  const issues: Issue[] = [];
  for (const [name, keys] of Object.entries(groups)) {
    const set = keys.filter((k) => hasValue(raw, k));
    if (set.length > 0 && set.length < keys.length)
      for (const k of keys.filter((x) => !hasValue(raw, x)))
        issues.push({ path: k, message: `is required when any ${name} variable is set` });
  }
  return issues;
}

/** True when every variable of the group is set. */
export function groupSet(raw: RawEnv, keys: readonly string[]): boolean {
  return keys.every((k) => hasValue(raw, k));
}

/** Issues shared by every process: AUTOPILOT_ENV is the deployment signal the submit guard reads. */
export function deploymentIssues(env: Deploy, autopilotEnv: Deploy | undefined): Issue[] {
  const issues: Issue[] = [];
  if (autopilotEnv !== undefined && autopilotEnv !== env)
    issues.push({ path: 'AUTOPILOT_ENV', message: 'must equal ENV' });
  if (!isLocalEnv(env) && autopilotEnv === undefined)
    issues.push({ path: 'AUTOPILOT_ENV', message: 'is required outside dev and test' });
  return issues;
}

/** One issue per listed variable that is missing outside dev and test. */
export function requiredOutsideLocal(env: Deploy, raw: RawEnv, keys: readonly string[]): Issue[] {
  if (isLocalEnv(env)) return [];
  return keys
    .filter((k) => !hasValue(raw, k))
    .map((k) => ({ path: k, message: 'is required outside dev and test' }));
}

/**
 * Parses `env` with `schema` (only the schema's own keys are read), then runs `cross` on the
 * result. Throws ConfigError with value-free issues.
 */
export function parseBootEnv<S extends z.ZodObject>(
  schema: S,
  env: RawEnv,
  cross: (raw: RawEnv, cfg: Readonly<z.output<S>>) => Issue[],
): Readonly<z.output<S>> {
  const raw: Record<string, string | undefined> = {};
  for (const key of Object.keys(schema.shape)) {
    const v = env[key];
    raw[key] = v === '' ? undefined : v;
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const seen = new Set<string>();
    const issues = parsed.error.issues
      .map((i) => {
        const key = String(i.path[0] ?? '');
        return {
          path: i.path.map(String).join('.') || '(root)',
          message: raw[key] === undefined ? 'is required' : 'is malformed',
        };
      })
      .filter((i) => !seen.has(i.path) && seen.add(i.path));
    throw new ConfigError(issues);
  }
  const cfg = Object.freeze(parsed.data);
  const issues = cross(raw, cfg);
  if (issues.length > 0) throw new ConfigError(issues);
  return cfg;
}

/** The lines a process entry prints before exiting with EXIT_CONFIG. Names only, never values. */
export function formatConfigError(service: string, err: ConfigError): string {
  return [
    `${service}: invalid configuration`,
    ...err.issues.map((i) => `  ${i.path} ${i.message}`),
  ].join('\n');
}

/** sysexits EX_CONFIG: the orchestrator sees a configuration failure, not a crash. */
export const EXIT_CONFIG = 78;
