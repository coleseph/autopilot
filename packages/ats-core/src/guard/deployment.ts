/**
 * Deployment resolution for the real-employer guard (T-008).
 *
 * "Prod" is a conjunction of independent signals, so no single environment
 * variable can turn submission on outside production:
 *  1. the build target baked in at bundle time (`__AUTOPILOT_BUILD_TARGET__`, a
 *     bundler define; absent in dev, tests and unbundled runs) is `prod`;
 *  2. the runtime environment says `AUTOPILOT_ENV=prod`;
 *  3. no test or CI marker is present (any marker forces non-prod).
 *
 * There is deliberately no override or "disable guard" switch.
 */

export type DeploymentEnv = 'prod' | 'staging' | 'dev' | 'test';

export interface Deployment {
  readonly env: DeploymentEnv;
  readonly isProd: boolean;
  /** Why the deployment is not prod; empty when it is. */
  readonly reasons: readonly string[];
}

export interface DeploymentSignals {
  /** Compile-time build target; see `readBuildTarget`. */
  readonly buildTarget: string;
  /** The process environment (or an equivalent record). */
  readonly env: Readonly<Record<string, string | undefined>>;
}

/** Any of these set (to anything but empty/"0"/"false") forces non-prod. */
export const TEST_MARKERS = [
  'CI',
  'GITHUB_ACTIONS',
  'VITEST',
  'VITEST_WORKER_ID',
  'JEST_WORKER_ID',
  'PLAYWRIGHT_TEST_BASE_URL',
  'TEST_WORKER_INDEX',
  'NODE_TEST_CONTEXT',
] as const;

declare const __AUTOPILOT_BUILD_TARGET__: string | undefined;

/** Reads the bundler-defined build target; `dev` when not defined. */
export function readBuildTarget(): string {
  return typeof __AUTOPILOT_BUILD_TARGET__ === 'string' ? __AUTOPILOT_BUILD_TARGET__ : 'dev';
}

function isSet(value: string | undefined): boolean {
  if (value === undefined) return false;
  const v = value.trim().toLowerCase();
  return v !== '' && v !== '0' && v !== 'false';
}

function declaredEnv(raw: string | undefined): DeploymentEnv {
  switch (raw?.trim().toLowerCase()) {
    case 'prod':
      return 'prod';
    case 'staging':
      return 'staging';
    case 'test':
      return 'test';
    default:
      return 'dev';
  }
}

/** Pure: resolve the deployment from explicit signals. */
export function resolveDeployment(signals: DeploymentSignals): Deployment {
  const reasons: string[] = [];
  const declared = declaredEnv(signals.env['AUTOPILOT_ENV']);
  if (signals.buildTarget !== 'prod') reasons.push(`build target is ${signals.buildTarget}`);
  if (declared !== 'prod') reasons.push(`AUTOPILOT_ENV is ${declared}`);
  const markers = TEST_MARKERS.filter((m) => isSet(signals.env[m]));
  if (markers.length > 0) reasons.push(`test/CI markers present: ${markers.join(', ')}`);
  const isProd = reasons.length === 0;
  const env: DeploymentEnv = isProd ? 'prod' : declared === 'prod' ? 'dev' : declared;
  return { env, isProd, reasons };
}

/** Resolve from the current process. */
export function currentDeployment(
  env: Readonly<Record<string, string | undefined>> = typeof process === 'undefined'
    ? {}
    : process.env,
): Deployment {
  return resolveDeployment({ buildTarget: readBuildTarget(), env });
}
