/**
 * SubmitGate (T-008): the only thing that may let an adapter click "submit".
 *
 * - Outside prod it refuses every real target, whatever the inputs. Its only
 *   non-prod "yes" is for loopback fixture hosts (T-007), which cannot be an
 *   employer, so adapter e2e tests run the same rules end to end.
 * - In prod it allows a live submit only for https targets on the Auto ATS
 *   allowlist, with no challenge on the page, after re-checking the lane
 *   policy at submit time (doc 04 section 6). Fixture targets are refused in prod.
 * - A page whose only checks are passive (T-954, ADR-0034) is refused like any other
 *   challenge unless the hiring system's passive-check switch (T-959) says yes for this
 *   application. The switch is closed by default and a throw counts as closed.
 * - Every decision is logged with its trace id. There is no bypass.
 */
import {
  personSendsSystemOfHost,
  type RegisteredHiringSystem as RegisteredSystem,
} from '@autopilot/core';
import { currentDeployment, type Deployment } from './deployment.js';
import type { ChallengeClass } from '../dom/challenges.js';
import { consoleGuardLogger, type GuardLogger } from './log.js';
import { isFixtureHost, matchesDomain, normalizedHost } from './hosts.js';

/** ATS domains the Auto lane may submit to (D-02: Greenhouse, Lever, Ashby). */
export const AUTO_SUBMIT_DOMAINS: readonly string[] = ['greenhouse.io', 'lever.co', 'ashbyhq.com'];

/**
 * The hiring system a target belongs to, for the per-system passive-check switch: a system of the
 * terms register (T-953, the contracts enum, through core) or our own fixture pages. T-956: one list of systems,
 * so the gate, the T-959 switch and the terms register cannot name a system differently.
 */
export type HiringSystem = RegisteredSystem | 'fixture';

const SYSTEM_BY_DOMAIN: Readonly<Record<string, RegisteredSystem>> = {
  'greenhouse.io': 'greenhouse',
  'lever.co': 'lever',
  'ashbyhq.com': 'ashby',
};

/**
 * True only when the system's T-959 switch lets this application go on past a passive check.
 * Until T-959 merges nothing passes one, so every check refuses. A throw counts as closed.
 */
export type PassiveCheckSwitch = (system: HiringSystem, applicationId: string) => Promise<boolean>;

/** The default switch until T-959 wires the real one: closed for every system. */
export const PASSIVE_CHECKS_CLOSED: PassiveCheckSwitch = () => Promise.resolve(false);

export interface LaneRecheckResult {
  readonly lane: 'auto' | 'one_tap' | 'manual';
  readonly policyVersion: string;
}

/** Re-evaluates the lane policy for an application at submit time (T-310). */
export type LaneRecheck = (applicationId: string) => Promise<LaneRecheckResult>;

/**
 * True when the global `auto.kill` switch is on (T-510, CO-8). A throw counts as on: the gate
 * fails closed, so an unreadable switch means Auto never submits.
 */
export type AutoKillCheck = () => Promise<boolean>;

/**
 * What the person's send approval says about this send (T-955). `covered` false carries a closed reason
 * code from the server, never a value. A throw counts as not covered (`approval_unreadable`).
 */
export type ApprovalVerdict =
  { readonly covered: true } | { readonly covered: false; readonly reason: string };

/** Asks whether one approval covers this application's send. Required, like `autoKilled`. */
export type ApprovalCheck = (applicationId: string) => Promise<ApprovalVerdict>;

export interface SubmitRequest {
  readonly applicationId: string;
  readonly traceId: string;
  readonly targetUrl: string;
  /** True when any challenge detector fired on the page (captcha, email code, login wall). */
  readonly challengePresent: boolean;
  /**
   * The most demanding class among the page's checks (T-954). Absent means interactive, so a
   * caller that does not classify is refused as before. Its presence also counts as a check.
   */
  readonly challengeClass?: ChallengeClass;
}

export type RefusalReason =
  | 'invalid_target'
  // T-754 D2: a system where the person sends. Refused by name, before every other rule.
  | 'person_sends_system'
  | 'non_prod_environment'
  | 'fixture_target_in_prod'
  | 'insecure_target'
  | 'ats_not_allowlisted'
  | 'challenge_present'
  | 'kill_switch_on'
  | 'kill_switch_unreadable'
  | 'approval_not_covered'
  | 'approval_unreadable'
  | 'lane_recheck_failed'
  | 'lane_not_auto'
  // In-app targets only (T-969 D2, in-app-gate.ts).
  | 'recipient_unreadable'
  | 'org_not_test_outside_prod'
  | 'test_org_needs_owner'
  | 'route_closed'
  | 'route_unreadable';

export type SubmitDecision =
  | { readonly allowed: true; readonly mode: 'live' | 'fixture'; readonly policyVersion: string }
  | { readonly allowed: false; readonly reason: RefusalReason; readonly detail: string };

export interface SubmitGate {
  check(request: SubmitRequest): Promise<SubmitDecision>;
}

export interface SubmitGateDeps {
  readonly laneRecheck: LaneRecheck;
  /** Required, so no gate can be built that skips the kill switch. */
  readonly autoKilled: AutoKillCheck;
  /** Per-system passive-check switch (T-959). Defaults to closed for every system. */
  readonly passiveChecksOpen?: PassiveCheckSwitch;
  /** Required (T-955), so no gate can be built that skips the send approval. Runs after `auto.kill` and before the lane re-check. */
  readonly approvalCheck: ApprovalCheck;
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
  const personSends = personSendsSystemOfHost(host);
  if (personSends !== null) return refuse('person_sends_system', personSends);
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
  if (hasChallenge(request) && request.challengeClass !== 'passive')
    return refuse('challenge_present', CHALLENGE_DETAIL);
  return null;
}

const CHALLENGE_DETAIL = 'a challenge is on the page';

function hasChallenge(request: SubmitRequest): boolean {
  return request.challengePresent || request.challengeClass !== undefined;
}

/** The system of an allowlisted or fixture target; null for anything else. */
export function hiringSystemOf(targetUrl: string): HiringSystem | null {
  if (isFixtureHost(targetUrl)) return 'fixture';
  const host = normalizedHost(targetUrl);
  if (host === null) return null;
  for (const [domain, system] of Object.entries(SYSTEM_BY_DOMAIN))
    if (matchesDomain(host, domain)) return system;
  return null;
}

/**
 * Only a passive page reaches here. Same refusal as any other check while the switch is closed.
 * Exported for its own tests: true only for a known system whose switch returns exactly `true`.
 */
export async function passiveCheckAllowed(
  passiveChecksOpen: PassiveCheckSwitch,
  request: SubmitRequest,
): Promise<boolean> {
  const system = hiringSystemOf(request.targetUrl);
  if (system === null) return false;
  try {
    // Only a real `true` opens it; anything else a switch store might return is closed.
    const open: unknown = await passiveChecksOpen(system, request.applicationId);
    return open === true;
  } catch {
    return false;
  }
}

async function decide(
  deployment: Deployment,
  laneRecheck: LaneRecheck,
  autoKilled: AutoKillCheck,
  passiveChecksOpen: PassiveCheckSwitch,
  approvalCheck: ApprovalCheck,
  request: SubmitRequest,
) {
  const early = checkTarget(deployment, request);
  if (early !== null) return early;
  // Before the kill switch, so with the switch closed the refusal is exactly the old one.
  if (hasChallenge(request) && !(await passiveCheckAllowed(passiveChecksOpen, request)))
    return refuse('challenge_present', CHALLENGE_DETAIL);
  // After the cheap target rules and before the lane re-check: a killed Auto never reaches
  // the lane policy, and an unreadable switch is treated as on.
  try {
    // Only an exact `false` means not killed: `true` is on, anything else is unreadable.
    const killed: unknown = await autoKilled();
    if (killed === true) return refuse('kill_switch_on', 'auto.kill is on');
    if (killed !== false)
      return refuse('kill_switch_unreadable', 'auto.kill answer is not a boolean');
  } catch (err) {
    return refuse('kill_switch_unreadable', err instanceof Error ? err.message : 'unknown error');
  }
  try {
    // Only an exact `covered: true` covers the send.
    const verdict: unknown = await approvalCheck(request.applicationId);
    const v = (verdict ?? {}) as { covered?: unknown; reason?: unknown };
    if (v.covered !== true)
      return refuse(
        'approval_not_covered',
        typeof v.reason === 'string' ? v.reason : 'approval answer is not covered',
      );
  } catch (err) {
    return refuse('approval_unreadable', err instanceof Error ? err.message : 'unknown error');
  }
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
  const { laneRecheck, autoKilled, approvalCheck } = deps;
  const passiveChecksOpen = deps.passiveChecksOpen ?? PASSIVE_CHECKS_CLOSED;
  return Object.freeze({
    async check(request: SubmitRequest): Promise<SubmitDecision> {
      const decision = await decide(
        deployment,
        laneRecheck,
        autoKilled,
        passiveChecksOpen,
        approvalCheck,
        request,
      );
      const fields = {
        traceId: request.traceId,
        applicationId: request.applicationId,
        targetHost: normalizedHost(request.targetUrl),
        env: deployment.env,
        ...(request.challengeClass === undefined ? {} : { challengeClass: request.challengeClass }),
        ...decision,
      };
      if (decision.allowed) logger.info('submit_gate.allowed', fields);
      else logger.warn('submit_gate.refused', fields);
      return decision;
    },
  });
}
