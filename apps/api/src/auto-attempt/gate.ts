/**
 * The rules of one automatic send, shared by the two channels of an attempt: the cloud runner
 * (T-409) and the person's own browser (T-957). Moved out of `service.ts` unchanged; only the route
 * reader differs, and the browser adds what its page looks like.
 *
 * `decideSend` is the click gate. In the caller's transaction it locks the person's approval row and
 * then the application (T-955 D10 order), reads the global kill switch (a throw counts as on), and
 * runs the preflight and the lane policy v2 (T-956) with today's limits, switches, terms and check
 * history. A placement other than `send` moves the application in the same transaction.
 */
import {
  autoPreflight,
  FormSchemaSchema,
  isFixtureHost,
  laneFormFacts,
  type AtsMatch,
  type FormSchema,
} from '@autopilot/ats-core';
import { AppError, type AutoRefusalReason } from '@autopilot/contracts';
import { InvalidTransitionError, sendStageMove, type SendCoverage } from '@autopilot/core';
import type { UserKey } from '@autopilot/crypto';
import { applyTransition, loadAutoApplication, loadSubmitFacts, type Tx } from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';
import { applySendMove, placeSend, planWithContext } from '@autopilot/sending';
import { checkSendCover } from '../send-approval/cover';
import type { SendGateOptions } from './types';

/** The settings the Auto preflight reads. Both default off and nothing here turns them on yet. */
export const AUTO_SETTINGS = { useDraftedAnswers: false, schemaConfirmed: false } as const;
/** Both channels place a send by the same rules and under the same name. */
const ACTOR = 'worker:auto_runner';
const TO_REVIEW = { kind: 'move', event: 'demote_lane', reason: 'lane_policy' } as const;

export interface LoadedApplication {
  readonly ats: 'greenhouse' | 'lever' | 'ashby';
  readonly state: string;
  readonly lane: string | null;
  readonly applyUrl: string;
  readonly match: AtsMatch;
  readonly schema: FormSchema;
  readonly formSchemaId: string | null;
  /** T-956: a deferral's `send_after` has not come yet. */
  readonly waiting: boolean;
}

/**
 * `atClick`: the click gate places a role that already went out itself (a skip, T-956 condition
 * 4), so only the bundle refuses it here.
 */
export async function loadApplication(
  tx: Tx,
  userId: string,
  applicationId: string,
  opts: SendGateOptions,
  atClick = false,
): Promise<LoadedApplication> {
  const row = await loadAutoApplication(tx, userId, applicationId);
  if (row === null || row.url === null) throw new AppError('not_found', 'Not found');
  // T-952: another copy of this role already went out; no form is served for this one.
  if (row.roleSent && !atClick) throw new Refused(['unavailable'], 'Application cannot run');
  let url: URL;
  try {
    url = new URL(row.url);
  } catch {
    throw new Refused(['unavailable'], 'Application cannot run');
  }
  if (isFixtureHost(url) && opts.allowFixtureHosts !== true) {
    throw new Refused(['unavailable'], 'Application cannot run');
  }
  for (const adapter of opts.adapters) {
    const match = adapter.detect(url);
    if (match === null) continue;
    const schema = FormSchemaSchema.safeParse(row.schema);
    // Auto never plans from a form it has not seen (section 4): no stored schema, no run.
    if (!schema.success || schema.data.ats !== match.ats) {
      throw new Refused(['form_unavailable'], 'Form not available');
    }
    return {
      ats: adapter.ats,
      state: row.state,
      lane: row.lane,
      applyUrl: url.href,
      match,
      schema: schema.data,
      formSchemaId: row.formSchemaId,
      waiting: row.waiting,
    };
  }
  throw new Refused(['unavailable'], 'Application cannot run');
}

/** A bundle refusal that carries its closed reason codes, so the attempt can record why. */
export class Refused extends AppError {
  constructor(
    readonly reasons: readonly AutoRefusalReason[],
    message: string,
  ) {
    super(
      'conflict',
      message,
      reasons.map((code) => ({ path: 'auto', code })),
    );
  }
}

/**
 * T-955: the person's one approval must cover this send. The check takes the approval row lock first
 * of all (D10: the approval row, then the application) and holds it until the caller's transaction
 * ends, so a withdrawal cannot slip between it and the `submit_intent` write, and the counts of
 * the day are read once per send (conditions 1, 2 and 7). An unreadable approval is not covered.
 */
async function coverSend(
  tx: Tx,
  userId: string,
  applicationId: string,
  at: Date,
): Promise<SendCoverage> {
  try {
    return await checkSendCover(tx, userId, applicationId, at);
  } catch {
    return { covered: false, reason: 'no_approval' };
  }
}

/**
 * T-1022: a page with an invisible check and a closed switch goes to the person's own send, with
 * the reason they read for any check. Called in the transaction that read the switch.
 */
export async function checkToReview(tx: Tx, applicationId: string): Promise<void> {
  await applyTransition(tx, {
    applicationId,
    event: 'demote_lane',
    actor: 'worker:auto_runner',
    reason: 'captcha_or_login_wall',
    trace: currentOrigin(),
  });
}

/** Applies `start_submit` through the state machine, stamping the approval that covered the send (D2). */
export async function startSubmit(
  tx: Tx,
  applicationId: string,
  approvalId: string,
  actor: 'worker:auto_runner' | 'worker:extension_send' = 'worker:auto_runner',
): Promise<void> {
  try {
    await applyTransition(tx, {
      applicationId,
      event: 'start_submit',
      actor,
      reason: 'lane_policy',
      trace: currentOrigin(),
      approvalId,
    });
  } catch (err) {
    // The row is locked and `auto_ready` was checked above, so this is a race with a user
    // action on another connection: refuse, and let the transaction roll back the intent.
    if (err instanceof InvalidTransitionError) throw new AppError('conflict', 'Not ready');
    throw err;
  }
}

/**
 * May this user's application be sent automatically? A live target reads the T-959 switch for its
 * system in `tx` (a throw counts as closed). A loopback fixture target, accepted only where
 * `allowFixtureHosts` is set, reads the `auto_runner` flag as before.
 */
export async function sendRoute(
  opts: SendGateOptions,
  tx: object,
  app: Pick<LoadedApplication, 'ats' | 'applyUrl'>,
  userId: string,
): Promise<{ readonly allowed: boolean; readonly passiveChecks: boolean }> {
  try {
    if (isFixtureHost(new URL(app.applyUrl))) {
      const allowed = await opts.autoAvailable(userId);
      // Only an exact `true` opens, and only with the route itself open (T-1022).
      const passive = allowed && (await opts.fixturePassiveChecks?.(userId)) === true;
      return { allowed, passiveChecks: passive };
    }
    return await opts.sendRouteAllows(tx, app.ats);
  } catch {
    return { allowed: false, passiveChecks: false };
  }
}

export async function killed(opts: SendGateOptions, tx: object): Promise<boolean> {
  try {
    return await opts.autoKilled(tx);
  } catch {
    return true; // unreadable means on: fail closed
  }
}

type SendRefusal = 'kill_switch' | 'lane_not_auto' | 'approval_not_covered' | 'not_ready';

type SendDecision<P extends string = never> =
  | {
      readonly send: true;
      readonly app: LoadedApplication;
      readonly approvalId: string;
      readonly policyVersion: string;
      readonly passiveChecks: boolean;
    }
  | { readonly send: false; readonly reason: SendRefusal | P };

interface SendQuestion<P extends string> {
  readonly userId: string;
  readonly applicationId: string;
  readonly key: UserKey;
  readonly at: Date;
  /**
   * The browser's own rules (T-957), read after the switches and before the placement: a closed
   * route or a page that may not be sent. An answer stops the send; it moves nothing by itself.
   */
  readonly before?: (
    app: LoadedApplication,
    route: { readonly allowed: boolean; readonly passiveChecks: boolean },
  ) => Promise<P | null>;
}

export async function decideSend<P extends string = never>(
  opts: SendGateOptions,
  tx: Tx,
  q: SendQuestion<P>,
): Promise<SendDecision<P>> {
  const { userId, applicationId, at } = q;
  const no = (reason: SendRefusal | P) => ({ send: false as const, reason });
  // D10 lock order: the approval row first, then the application row.
  const cover = await coverSend(tx, userId, applicationId, at);
  const facts = await loadSubmitFacts(tx, userId, applicationId); // locks the application
  if (facts === null || facts.state !== 'auto_ready') return no('not_ready');
  if (await killed(opts, tx)) return no('kill_switch');
  const notPlaced = () => no(cover.covered ? 'lane_not_auto' : 'approval_not_covered');
  const review = async () => {
    await applySendMove(tx, applicationId, ACTOR, TO_REVIEW);
    return notPlaced();
  };
  const app = await loadApplication(tx, userId, applicationId, opts, true).catch((err: unknown) => {
    if (err instanceof Refused) return null;
    throw err;
  });
  // The form or the target can no longer be used: nothing to place, the person looks at it.
  if (app === null) return review();
  // T-956: `defer_send` moved this send to a later day; nothing goes out before it.
  if (app.waiting) return no('not_ready');
  // T-959: the per-system switch is read again here, at the click.
  const route = await sendRoute(opts, tx, app, userId);
  const stopped = (await q.before?.(app, route)) ?? null;
  if (stopped !== null) return no(stopped);
  const { plan, ctx } = await planWithContext(tx, userId, applicationId, app.schema, q.key);
  const pre = autoPreflight(app.schema, ctx, plan, AUTO_SETTINGS);
  const placement = await placeSend(tx, {
    userId,
    applicationId,
    at,
    target: app,
    facts,
    cover,
    routeOpen: route.allowed,
    form: laneFormFacts(app.schema, ctx, plan),
    readyAdapters: new Set(opts.adapters.map((a) => a.ats)),
    allowFixtureHosts: opts.allowFixtureHosts === true,
  });
  const move = sendStageMove(placement);
  if (move.kind !== 'send') {
    const codes = placement.reasons.map((r) => r.code);
    await applySendMove(tx, applicationId, ACTOR, move, codes);
    return notPlaced();
  }
  // A plan that no longer passes the preflight is for the person to look at. `send` is never
  // placed without cover; the check keeps that true whatever the rules become.
  if (!pre.ok || !cover.covered) return review();
  return {
    send: true,
    app,
    approvalId: cover.approvalId,
    policyVersion: placement.policyVersion,
    passiveChecks: route.passiveChecks,
  };
}
