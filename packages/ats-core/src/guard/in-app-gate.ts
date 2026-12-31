/**
 * SubmitGate's second target kind, `in_app` (T-969 D2, docs/design/T-969.md): the gate for delivering an
 * application to an employer inside the app. There is no page and no URL, so there is no URL rule and no
 * challenge rule. Everything else is the same gate, with the same required dependencies, in this order:
 *
 *   1. the deployment rule (D9, AC 5): outside prod only a test organisation receives; in prod a test
 *      organisation receives only from an account with the owner flag;
 *   2. `auto.kill`;
 *   3. the T-959 switch for `('autopilot', 'in_app')`;
 *   4. the send approval (T-955);
 *   5. the lane re-check (T-956).
 *
 * Every dependency is required, so no gate can be built that skips one. A throw, or any answer that is
 * not exactly the expected value, refuses. A send the person presses has its own, shorter gate
 * (`createInAppPersonGate`), which keeps rule 1. Every decision is logged with its trace id. The database
 * delivery definer repeats the deployment rule as a second, independent layer (part 2).
 */
import { z } from 'zod';
import { currentDeployment } from './deployment.js';
import { consoleGuardLogger } from './log.js';
import type {
  ApprovalCheck,
  AutoKillCheck,
  LaneRecheck,
  LaneRecheckResult,
  RefusalReason,
  SubmitDecision,
  SubmitGateDeps,
} from './submit-gate.js';

/** Who receives, as the delivery reads it fresh: whether the organisation is a test one, and the sender's owner flag. */
export interface InAppRecipient {
  readonly isTest: boolean;
  readonly senderIsOwner: boolean;
}

export type InAppRecipientCheck = (orgId: string, applicationId: string) => Promise<InAppRecipient>;

/** The T-959 switch for `('autopilot', 'in_app')` for this application's sender. Only `true` opens it. */
export type InAppRouteCheck = (applicationId: string) => Promise<boolean>;

export interface InAppGateDeps {
  readonly laneRecheck: LaneRecheck;
  readonly autoKilled: AutoKillCheck;
  readonly approvalCheck: ApprovalCheck;
  readonly recipient: InAppRecipientCheck;
  readonly routeOpen: InAppRouteCheck;
  readonly deployment?: SubmitGateDeps['deployment'];
  readonly logger?: SubmitGateDeps['logger'];
}

const InAppSubmitRequestSchema = z.strictObject({
  applicationId: z.uuid(),
  orgId: z.uuid(),
  jobId: z.uuid(),
  traceId: z.string().min(1).max(200),
});
export type InAppSubmitRequest = z.infer<typeof InAppSubmitRequestSchema>;

export interface InAppGate {
  checkInApp(request: InAppSubmitRequest): Promise<SubmitDecision>;
}

const refuse = (reason: RefusalReason, detail: string): SubmitDecision => ({
  allowed: false,
  reason,
  detail,
});

const message = (err: unknown) => (err instanceof Error ? err.message : 'unknown error');

/** The deployment rule (D9), the same for an automatic send and a person's own. null when it holds. */
async function recipientRefusal(
  recipient: InAppRecipientCheck,
  isProd: boolean,
  envReasons: readonly string[],
  request: InAppSubmitRequest,
): Promise<SubmitDecision | null> {
  let who: unknown;
  try {
    who = await recipient(request.orgId, request.applicationId);
  } catch (err) {
    return refuse('recipient_unreadable', message(err));
  }
  const r = (who ?? {}) as Partial<Record<keyof InAppRecipient, unknown>>;
  if (typeof r.isTest !== 'boolean') return refuse('recipient_unreadable', 'no test flag');
  if (!isProd && !r.isTest)
    return refuse('org_not_test_outside_prod', `not prod (${envReasons.join('; ')})`);
  if (isProd && r.isTest && r.senderIsOwner !== true)
    return refuse('test_org_needs_owner', 'a test organisation receives only from the owner');
  return null;
}

async function decide(
  deps: InAppGateDeps,
  isProd: boolean,
  envReasons: readonly string[],
  request: InAppSubmitRequest,
): Promise<SubmitDecision> {
  const refused = await recipientRefusal(deps.recipient, isProd, envReasons, request);
  if (refused !== null) return refused;
  try {
    // Only an exact `false` means not killed: `true` is on, anything else is unreadable.
    const killed: unknown = await deps.autoKilled();
    if (killed === true) return refuse('kill_switch_on', 'auto.kill is on');
    if (killed !== false)
      return refuse('kill_switch_unreadable', 'auto.kill answer is not a boolean');
  } catch (err) {
    return refuse('kill_switch_unreadable', message(err));
  }
  try {
    const open: unknown = await deps.routeOpen(request.applicationId);
    if (open !== true) return refuse('route_closed', 'the in-app send route is not open');
  } catch (err) {
    return refuse('route_unreadable', message(err));
  }
  try {
    // Only an exact `covered: true` covers the send.
    const verdict: unknown = await deps.approvalCheck(request.applicationId);
    const v = (verdict ?? {}) as { covered?: unknown; reason?: unknown };
    if (v.covered !== true)
      return refuse(
        'approval_not_covered',
        typeof v.reason === 'string' ? v.reason : 'approval answer is not covered',
      );
  } catch (err) {
    return refuse('approval_unreadable', message(err));
  }
  let lane: LaneRecheckResult;
  try {
    lane = await deps.laneRecheck(request.applicationId);
  } catch (err) {
    return refuse('lane_recheck_failed', message(err));
  }
  if (lane.lane !== 'auto')
    return refuse('lane_not_auto', `lane is ${lane.lane} (${lane.policyVersion})`);
  return {
    allowed: true,
    mode: isProd ? 'live' : 'fixture',
    policyVersion: lane.policyVersion,
  };
}

interface GateBase {
  readonly deployment?: InAppGateDeps['deployment'];
  readonly logger?: InAppGateDeps['logger'];
}

type Decide = (
  isProd: boolean,
  envReasons: readonly string[],
  request: InAppSubmitRequest,
) => Promise<SubmitDecision>;

/** Parses, decides and logs: the shell both gates share, so no decision goes unlogged. */
function gateOf(base: GateBase, by: 'worker' | 'person', decideOn: Decide): InAppGate {
  const deployment = Object.freeze({ ...(base.deployment ?? currentDeployment()) });
  const logger = base.logger ?? consoleGuardLogger;
  return Object.freeze({
    async checkInApp(request: InAppSubmitRequest): Promise<SubmitDecision> {
      const parsed = InAppSubmitRequestSchema.safeParse(request);
      const decision = parsed.success
        ? await decideOn(deployment.isProd, deployment.reasons, parsed.data)
        : refuse('invalid_target', 'in-app request does not parse');
      const fields = {
        traceId: parsed.success ? parsed.data.traceId : null,
        applicationId: parsed.success ? parsed.data.applicationId : null,
        orgId: parsed.success ? parsed.data.orgId : null,
        target: 'in_app' as const,
        by,
        env: deployment.env,
        ...decision,
      };
      if (decision.allowed) logger.info('submit_gate.allowed', fields);
      else logger.warn('submit_gate.refused', fields);
      return decision;
    },
  });
}

export function createInAppGate(deps: InAppGateDeps): InAppGate {
  const frozen: InAppGateDeps = Object.freeze({ ...deps });
  return gateOf(frozen, 'worker', (isProd, reasons, request) =>
    decide(frozen, isProd, reasons, request),
  );
}

export interface InAppPersonGateDeps extends GateBase {
  readonly recipient: InAppRecipientCheck;
  /**
   * True only when the person approved this application with the press that asks for this send, and
   * nothing it is built from changed since. Read in the send transaction.
   */
  readonly personApproved: (applicationId: string) => Promise<boolean>;
}

/**
 * The gate for a send the person presses (T-969 D5). The deployment rule is the same one. Their own
 * press takes the place of the standing approval and the lane; `auto.kill` and the T-959 switch stop
 * automatic sending only, so neither is asked here.
 */
export function createInAppPersonGate(deps: InAppPersonGateDeps): InAppGate {
  const frozen: InAppPersonGateDeps = Object.freeze({ ...deps });
  return gateOf(frozen, 'person', async (isProd, reasons, request) => {
    const refused = await recipientRefusal(frozen.recipient, isProd, reasons, request);
    if (refused !== null) return refused;
    try {
      const approved: unknown = await frozen.personApproved(request.applicationId);
      if (approved !== true)
        return refuse('approval_not_covered', 'the person has not approved what would be sent');
    } catch (err) {
      return refuse('approval_unreadable', message(err));
    }
    return { allowed: true, mode: isProd ? 'live' : 'fixture', policyVersion: 'person' };
  });
}
