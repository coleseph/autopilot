/**
 * The person's own browser sends an application (T-957, docs/design/T-957.md).
 *
 * - The caller is a paired extension: the user and the browser come from its access token, and the
 *   attempt token in the body must name both. A token or permit that does not fit answers one 401
 *   and writes its precise reason to the audit log (D4).
 * - `next` hands out at most one application at a time per person. It creates the attempt in the
 *   transaction that asked `extensionMayClaim`, then builds the bundle as for the runner.
 * - `permit` and `redeem` run the same rules (`rules.ts`). A permit reserves nothing. Only the
 *   redemption writes `submit_intent` and `start_submit`, and only its `go` allows the click (D2).
 * - `result` is accepted once. After a `go` nothing is ever tried again (D6).
 *
 * The pause of T-960 does not exist yet; its item adds it to the rules.
 */
import {
  AppError,
  type AuditReason,
  type ExtensionPageFacts,
  type ExtensionSendRefusal,
} from '@autopilot/contracts';
import { currentDeployment, isFixtureHost } from '@autopilot/ats-core';
import type { UserKey } from '@autopilot/crypto';
import {
  AttemptActiveError,
  anySendRouteOpen,
  applyTransition,
  attemptStartedAt,
  beginSubmitIntent,
  checkSendPermit,
  claimBundle,
  closeAttempt,
  endLostAttempts,
  EXTENSION_TRIES,
  extensionMayClaim,
  finishUnconfirmedSend,
  flagPilotAttempt,
  heldAttempt,
  issueAttempt,
  issueSendPermit,
  listWaitingForBrowser,
  loadAutoApplication,
  lockSendApproval,
  newAttemptToken,
  parseAttemptToken,
  lockAttempt,
  recordRunnerTrace,
  revokeSendPermits,
  settleWithToken,
  useSendPermit,
  type AttemptIdentity,
  type ParsedAttemptToken,
  type Tx,
} from '@autopilot/db';
import { currentOrigin, writeAudit } from '@autopilot/observability';
import { buildBundle } from '../auto-attempt/bundle';
import { killed, loadApplication, Refused, startSubmit } from '../auto-attempt/gate';
import { snapshotSubmittedApplication } from '@autopilot/sending';
import { checkExtensionSend, pageOf, toOneClick } from './rules';
import type {
  ExtensionSendOptions,
  ExtensionSendService,
  NextAnswer,
  PairedBrowser,
  PermitAnswer,
  RedeemAnswer,
} from './types';

const db = (tx: object): Tx => tx as Tx;
/** Applications looked at in one call; the next call comes a minute later. */
const LOOK_AT = 5;
const ACTOR = 'system:extension_send';
type Token = ParsedAttemptToken & { readonly pairingId: string };
/** What a transaction decided. A refusal of credentials is thrown only after it committed its audit row. */
type Outcome<T> = { readonly ok: T } | { readonly badToken: true };

/**
 * One generic answer for a bad attempt token or permit. Not 401: the browser's own access token was
 * good, and on a 401 the extension would refresh it, ask again and then end its pairing.
 */
const refusedToken = (): AppError => new AppError('forbidden', 'Not allowed');

function answer<T>(o: Outcome<T>): T {
  if ('badToken' in o) throw refusedToken();
  return o.ok;
}

/** The attempt token must be the caller's own; the browser comes from the access token. */
function tokenOf(who: PairedBrowser, raw: string): Token {
  const parsed = parseAttemptToken(raw);
  if (parsed?.userId !== who.userId) throw refusedToken();
  return { ...parsed, pairingId: who.pairingId };
}

const auditRefusal = (tx: Tx, userId: string, attemptId: string, reason: AuditReason) =>
  writeAudit(tx, {
    userId,
    actor: ACTOR,
    action: 'application.send_permit.refused',
    target: { type: 'send_attempt', id: attemptId },
    reason,
  });

/** Ends the attempt on a refusal: its permit is burnt and the refusal is on record (section 4). */
async function refuse(
  tx: Tx,
  token: Token,
  reason: ExtensionSendRefusal,
): Promise<{ readonly refused: ExtensionSendRefusal }> {
  await revokeSendPermits(tx, token.userId, { attemptId: token.attemptId });
  await settleWithToken(tx, token, { outcome: 'refused', reasons: [reason] });
  await auditRefusal(tx, token.userId, token.attemptId, reason);
  return { refused: reason };
}

/** Creates the attempt for one waiting application, or says why this one is passed over. */
async function claimOne(
  opts: ExtensionSendOptions,
  tx: Tx,
  who: PairedBrowser,
  waiting: { readonly applicationId: string; readonly lost: number },
): Promise<{ readonly token: string; readonly claimed: AttemptIdentity } | null> {
  const { userId, pairingId } = who;
  const { applicationId } = waiting;
  if (waiting.lost >= EXTENSION_TRIES) {
    await toOneClick(tx, applicationId, 'retries_exhausted');
    return null;
  }
  let app;
  try {
    app = await loadApplication(tx, userId, applicationId, opts);
  } catch (err) {
    if (!(err instanceof Refused)) throw err;
    await toOneClick(tx, applicationId, 'lane_policy');
    return null;
  }
  const url = new URL(app.applyUrl);
  if (isFixtureHost(url)) {
    if (!(await opts.autoAvailable(userId))) return null;
  } else {
    const may = await extensionMayClaim(tx, { userId, applicationId });
    if (!may.allowed) {
      // No route at all is left for this person: it does not wait for a browser that may not send.
      if (may.reason === 'route_closed' && !(await anySendRouteOpen(tx, userId, app.ats)))
        await toOneClick(tx, applicationId, 'send_route_closed');
      return null;
    }
  }
  const token = newAttemptToken(userId);
  await issueAttempt(tx, {
    userId,
    applicationId,
    targetHost: url.host.toLowerCase(),
    token,
    pairingId,
  });
  const parsed = parseAttemptToken(token.token);
  const claimed = parsed === null ? null : await claimBundle(tx, { ...parsed, pairingId });
  if (claimed === null) throw new Error('a new attempt could not be claimed');
  return { token: token.token, claimed };
}

/** A bundle that could not be built: the attempt ends, and the person looks at the application. */
async function bundleRefused(
  opts: ExtensionSendOptions,
  who: PairedBrowser,
  token: string,
  applicationId: string,
  err: Refused,
): Promise<void> {
  await opts.db.withUserTx(who.userId, async (t) => {
    const tx = db(t);
    const settled = await settleWithToken(tx, tokenOf(who, token), {
      outcome: 'refused',
      reasons: [...err.reasons],
    });
    // A switch that closed meanwhile, or an application that moved on, is not for the person.
    const quiet = ['not_ready', 'kill_switch', 'auto_off'];
    if (settled !== null && !err.reasons.every((r) => quiet.includes(r)))
      await toOneClick(tx, applicationId, 'lane_policy');
  });
}

async function next(
  opts: ExtensionSendOptions,
  who: PairedBrowser,
  traceId: string,
): Promise<NextAnswer> {
  let got: Awaited<ReturnType<typeof claimOne>> | 'stopped';
  try {
    got = await opts.db.withUserTx(who.userId, async (t) => {
      const tx = db(t);
      if (await killed(opts, tx)) return 'stopped';
      await endLostAttempts(tx, who.userId, who.pairingId);
      for (const waiting of await listWaitingForBrowser(tx, who.userId, LOOK_AT)) {
        const claim = await claimOne(opts, tx, who, waiting);
        if (claim !== null) return claim;
      }
      return null;
    });
  } catch (err) {
    if (err instanceof AttemptActiveError) return { idle: 'busy' };
    throw err;
  }
  if (got === 'stopped') return { idle: 'stopped' };
  if (got === null) return { idle: 'nothing_waiting' };
  try {
    const bundle = await buildBundle(opts, got.claimed, traceId);
    // The extension cannot use a second address yet (T-1014), so it is not given one.
    delete bundle.fallbacks;
    return { attempt: { ...bundle, token: got.token } };
  } catch (err) {
    if (!(err instanceof Refused)) throw err;
    await bundleRefused(opts, who, got.token, got.claimed.applicationId, err);
    return { idle: 'nothing_waiting' };
  }
}

/** The attempt, live, locked, at the step the call needs; else an audit row and the one 403. */
async function liveAttempt(
  tx: Tx,
  token: Token,
  at: 'bundle_served' | 'permit_issued',
): Promise<AttemptIdentity | null> {
  const attempt = await lockAttempt(tx, token, at);
  if (attempt === null) await auditRefusal(tx, token.userId, token.attemptId, 'attempt_not_live');
  return attempt;
}

interface Ask {
  readonly token: string;
  readonly page: ExtensionPageFacts;
}

async function permit(
  opts: ExtensionSendOptions,
  who: PairedBrowser,
  req: Ask,
  at: Date,
  traceId: string,
): Promise<PermitAnswer> {
  const token = tokenOf(who, req.token);
  const key = await opts.keys.get(who.userId);
  const env = (opts.deployment ?? currentDeployment()).env;
  return answer(
    await opts.db.withUserTx(who.userId, async (t): Promise<Outcome<PermitAnswer>> => {
      const tx = db(t);
      const attempt = await liveAttempt(tx, token, 'bundle_served');
      if (attempt === null) return { badToken: true };
      const { page } = req;
      const check = await checkExtensionSend(opts, tx, { ...attempt, key, page, at, traceId });
      if (!check.send) return { ok: await refuse(tx, token, check.reason) };
      const issued = await issueSendPermit(tx, token, {
        ...pageOf(check.app.applyUrl),
        env,
        checkClass: page.checkClass === 'passive' ? 'passive' : 'none',
      });
      if (issued === null) return { badToken: true };
      return { ok: { permit: issued.permit, expiresAt: issued.expiresAt.toISOString(), env } };
    }),
  );
}

async function redeem(
  opts: ExtensionSendOptions,
  who: PairedBrowser,
  req: Ask & { readonly permit: string },
  at: Date,
  traceId: string,
): Promise<RedeemAnswer> {
  const token = tokenOf(who, req.token);
  const key = await opts.keys.get(who.userId);
  const env = (opts.deployment ?? currentDeployment()).env;
  return answer(
    await opts.db.withUserTx(who.userId, async (t): Promise<Outcome<RedeemAnswer>> => {
      const tx = db(t);
      const { page } = req;
      // D10 lock order: the approval row, then the attempt, its permit, and the application. `next`
      // takes the attempt and then the application, and a report the attempt and then the permit.
      await lockSendApproval(tx, who.userId);
      const held = await lockAttempt(tx, token, 'permit_issued');
      const defect = await checkSendPermit(tx, token, req.permit, { ...pageOf(page.url), env });
      if (defect !== null) {
        // The permit is burnt with its attempt. A replay after a `go` changes nothing.
        if (held !== null) {
          await revokeSendPermits(tx, who.userId, { attemptId: token.attemptId });
          await settleWithToken(tx, token, { outcome: 'refused', reasons: [defect] });
        }
        await auditRefusal(tx, who.userId, token.attemptId, defect);
        return { badToken: true };
      }
      const attempt = await liveAttempt(tx, token, 'permit_issued');
      if (attempt === null) return { badToken: true };
      const check = await checkExtensionSend(opts, tx, { ...attempt, key, page, at, traceId });
      if (!check.send) return { ok: await refuse(tx, token, check.reason) };
      const { applicationId } = attempt;
      // Both rows are locked in this transaction, so a miss here is a bug: roll everything back.
      if (!(await useSendPermit(tx, token.attemptId))) throw refusedToken();
      if ((await beginSubmitIntent(tx, token)) === null) throw refusedToken();
      await startSubmit(tx, applicationId, check.approvalId, 'worker:extension_send');
      return { ok: { go: true } };
    }),
  );
}

/** `submitted`: the snapshot of what was sent, the state and the audit row, as for the runner. */
async function recordSubmitted(
  tx: Tx,
  sent: { readonly userId: string; readonly applicationId: string; readonly attemptId: string },
  startedAt: Date,
  key: UserKey,
): Promise<void> {
  const { userId, applicationId } = sent;
  await recordRunnerTrace(tx, {
    userId,
    applicationId,
    outcome: 'submitted',
    challengeDetected: false,
    startedAt,
    runtime: 'extension',
  });
  const app = await loadAutoApplication(tx, userId, applicationId);
  await snapshotSubmittedApplication(tx, userId, applicationId, app?.formSchemaId ?? null, key);
  await applyTransition(tx, {
    applicationId,
    event: 'submit_succeeded',
    actor: 'worker:extension_send',
    trace: currentOrigin(),
  });
  await writeAudit(tx, {
    userId,
    actor: ACTOR,
    action: 'application.submit.auto',
    target: { type: 'application', id: applicationId },
  });
}

/**
 * A report with no `go` before it. Nothing should have been pressed: the attempt ends and counts as
 * lost. When it says `submitted`, the extension pressed on its own (a bug, or a changed copy), so the
 * application leaves automatic sending and the report is audited. It never closes the route by itself, as the
 * runner's does: any person can change their own copy, and one report must not stop everybody.
 */
async function withoutGo(tx: Tx, attempt: AttemptIdentity, submitted: boolean): Promise<void> {
  const { userId, applicationId, attemptId } = attempt;
  await revokeSendPermits(tx, userId, { attemptId });
  await closeAttempt(tx, attemptId, { outcome: 'lost' });
  if (!submitted) return;
  await writeAudit(tx, {
    userId,
    actor: ACTOR,
    action: 'application.submit.anomaly',
    target: { type: 'application', id: applicationId },
  });
  await flagPilotAttempt(tx, attemptId, 'wrong_submit', currentOrigin().traceId);
  await toOneClick(tx, applicationId, 'lane_policy');
}

async function result(
  opts: ExtensionSendOptions,
  who: PairedBrowser,
  req: Parameters<ExtensionSendService['result']>[1],
  at: Date,
): Promise<void> {
  const token = tokenOf(who, req.token);
  const { outcome } = req;
  // The data key is I/O, so it is read before the transaction. Only a submit needs it (snapshot).
  const key = outcome === 'submitted' ? await opts.keys.get(who.userId) : null;
  const recorded = await opts.db.withUserTx(who.userId, async (t) => {
    const tx = db(t);
    // Not bounded by the attempt's 15 minutes: a browser that clicked must be able to say so.
    const attempt = await heldAttempt(tx, token);
    if (attempt === null) return false;
    if (!attempt.clicked) {
      await withoutGo(tx, attempt, outcome === 'submitted');
      return true;
    }
    if ((await settleWithToken(tx, token, { outcome })) === null) return false;
    const startedAt = (await attemptStartedAt(tx, attempt.attemptId)) ?? at;
    if (key !== null) await recordSubmitted(tx, attempt, startedAt, key);
    else if (outcome !== 'submitted')
      await finishUnconfirmedSend(tx, { ...attempt, outcome, startedAt, trace: currentOrigin() });
    return true;
  });
  if (!recorded) throw new AppError('conflict', 'Already recorded');
}

export function createExtensionSendService(opts: ExtensionSendOptions): ExtensionSendService {
  const now = opts.now ?? (() => new Date());
  return {
    next: (who, traceId) => next(opts, who, traceId),
    permit: (who, req, traceId) => permit(opts, who, req, now(), traceId),
    redeem: (who, req, traceId) => redeem(opts, who, req, now(), traceId),
    result: (who, req) => result(opts, who, req, now()),
  };
}
