/**
 * SubmitGate (T-008): the only thing that may let an adapter click "submit".
 *
 * - Outside prod it refuses every real target, whatever the inputs. Its only
 *   non-prod "yes" is for loopback fixture hosts (T-007), which cannot be an
 *   employer, so adapter e2e tests run the same rules end to end.
 * - In prod it allows a live submit only for https targets on the Auto ATS
 *   allowlist, with no challenge on the page, after re-checking the lane
 *   policy at submit time (doc 04 section 6). Fixture targets are refused in prod.
 * - The global `auto.kill` incident switch (T-510 CO-8) is read on every check,
 *   fixture or live: while it is on, or when it cannot be read, nothing submits.
 * - Every decision is logged with its trace id. There is no bypass.
 */
import { currentDeployment, type Deployment } from './deployment.js';
import { consoleGuardLogger, type GuardLogger } from './log.js';
import { isFixtureHost, matchesDomain, normalizedHost } from './hosts.js';

/** ATS domains the Auto lane may submit to (D-02: Greenhouse, Lever, Ashby). */
export const AUTO_SUBMIT_DOMAINS: readonly string[] = ['greenhouse.io', 'lever.co', 'ashbyhq.com'];

export interface LaneRecheckResult {
  readonly lane: 'auto' | 'one_tap' | 'manual';
  readonly policyVersion: string;
}

/**
 * Reads the global `auto.kill` incident switch (T-510 CO-8). True means Auto is stopped.
 * A rejection is treated as "on": the gate refuses rather than submit unchecked.
 */
export type AutoKillCheck = () => Promise<boolean>;

/** Re-evaluates the lane policy for an application at submit time (T-310). */
export type LaneRecheck = (applicationId: string) => Promise<LaneRecheckResult>;

export interface SubmitRequest {
  readonly applicationId: string;
  readonly traceId: string;
  readonly targetUrl: string;
  /** True when any challenge detector fired on the page (captcha, email code, login wall). */
  readonly challengePresent: boolean;
}

export type RefusalReason =
  | 'invalid_target'
  | 'non_prod_environment'
  | 'fixture_target_in_prod'
  | 'insecure_target'
  | 'ats_not_allowlisted'
  | 'challenge_present'
  | 'auto_killed'
  | 'kill_switch_unavailable'
  | 'lane_recheck_failed'
  | 'lane_not_auto';

export type SubmitDecision =
  | { readonly allowed: true; readonly mode: 'live' | 'fixture'; readonly policyVersion: string }
  | { readonly allowed: false; readonly reason: RefusalReason; readonly detail: string };

export interface SubmitGate {
  check(request: SubmitRequest): Promise<SubmitDecision>;
}

export interface SubmitGateDeps {
  readonly laneRecheck: LaneRecheck;
  /** Required: there is no gate that skips the incident switch. */
  readonly autoKilled: AutoKillCheck;
  /** Defaults to the current process; tests pass an explicit deployment. */
  readonly deployment?: Deployment;
  readonly logger?: GuardLogger;
}

function refuse(reason: RefusalReason, detail: string): SubmitDecision {
  return { allowed: false, reason, detail };
}

/** Synchronous rules over the target and page; null means "go on to the lane re-check". */
export function checkTarget(deployment: Deployment, request: SubmitRequest): SubmitDecision | null {
  const host = normalizedHost(request.targetUrl);
  if (host === null) return refuse('invalid_target', 'target URL does not parse');
  const fixture = isFixtureHost(request.targetUrl);
  if (!deployment.isProd && !fixture) {
    return refuse('non_prod_environment', `not prod (${deployment.reasons.join('; ')})`);
  }
  if (deployment.isProd) {
    if (fixture) return refuse('fixture_target_in_prod', host);
    if (!request.targetUrl.toLowerCase().startsWith('https://')) {
      return refuse('insecure_target', 'live submits require https');
    }
    if (!AUTO_SUBMIT_DOMAINS.some((d) => matchesDomain(host, d))) {
      return refuse('ats_not_allowlisted', host);
    }
  }
  if (request.challengePresent) return refuse('challenge_present', 'a challenge is on the page');
  return null;
}

async function decide(
  deployment: Deployment,
  autoKilled: AutoKillCheck,
  laneRecheck: LaneRecheck,
  request: SubmitRequest,
) {
  const early = checkTarget(deployment, request);
  if (early !== null) return early;
  let killed: boolean;
  try {
    killed = await autoKilled();
  } catch (err) {
    return refuse(
      'kill_switch_unavailable',
      err instanceof Error ? err.message : 'auto.kill could not be read',
    );
  }
  if (killed) return refuse('auto_killed', 'the auto.kill incident switch is on');
  let lane: LaneRecheckResult;
  try {
    lane = await laneRecheck(request.applicationId);
  } catch (err) {
    return refuse('lane_recheck_failed', err instanceof Error ? err.message : 'unknown error');
  }
  if (lane.lane !== 'auto')
    return refuse('lane_not_auto', `lane is ${lane.lane} (${lane.policyVersion})`);
  const mode = deployment.isProd ? ('live' as const) : ('fixture' as const);
  return { allowed: true as const, mode, policyVersion: lane.policyVersion };
}

export function createSubmitGate(deps: SubmitGateDeps): SubmitGate {
  const deployment = Object.freeze({ ...(deps.deployment ?? currentDeployment()) });
  const logger = deps.logger ?? consoleGuardLogger;
  const { laneRecheck, autoKilled } = deps;
  return Object.freeze({
    async check(request: SubmitRequest): Promise<SubmitDecision> {
      const decision = await decide(deployment, autoKilled, laneRecheck, request);
      const fields = {
        traceId: request.traceId,
        applicationId: request.applicationId,
        targetHost: normalizedHost(request.targetUrl),
        env: deployment.env,
        ...decision,
      };
      if (decision.allowed) logger.info('submit_gate.allowed', fields);
      else logger.warn('submit_gate.refused', fields);
      return decision;
    },
  });
}
