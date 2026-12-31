/**
 * The Auto runner's attempt API (T-409 sections 6 and 7, docs/design/T-409.md).
 *
 * - The token is `Authorization: Attempt <token>`; its user id opens that user's RLS scope and the
 *   hash must match (packages/db auto-attempts). Every failure is the same 401.
 * - `bundle`: single use. Claims the attempt, then re-reads everything a run needs under the
 *   user's RLS and re-runs `autoPreflight`; anything that fails stops the attempt before the
 *   runner holds a value. KMS and file reads are I/O, so they happen outside transactions (T-102).
 * - `submitIntent`: the click gate. In one transaction it locks the person's approval row and then
 *   the application (T-955 D10 order), reads the global kill switch (a throw counts as on), and
 *   re-runs the preflight and the lane policy v2 (T-956) with today's limits, switches, terms and
 *   check history. Only a `send` marks the attempt `submit_intent` and applies `start_submit`
 *   through the state machine. Any other placement moves the application in the same transaction:
 *   it waits until tomorrow, is skipped, or goes to the person's review. A stale attempt, the kill
 *   switch and a wait that has not ended change nothing.
 * - `result`: settles the attempt with a closed-shape result. The workflow applies the outcome.
 */
import {
  autoPreflight,
  FillPlanSchema,
  FormSchemaSchema,
  isFixtureHost,
  laneFormFacts,
  toFillPlan,
  type AtsMatch,
  type FormSchema,
} from '@autopilot/ats-core';
import { AppError, type AutoBundle, type AutoRefusalReason } from '@autopilot/contracts';
import { InvalidTransitionError, sendStageMove, type SendCoverage } from '@autopilot/core';
import {
  applyTransition,
  beginSubmitIntent,
  claimBundle,
  loadAutoApplication,
  loadSubmitFacts,
  parseAttemptToken,
  attemptStartedAt,
  flagPilotAttempt,
  recordRunnerTrace,
  peekAttempt,
  settleWithToken,
  type ParsedAttemptToken,
  type Tx,
} from '@autopilot/db';
import { currentOrigin, writeAudit } from '@autopilot/observability';
import {
  applySendMove,
  placeSend,
  planWithContext,
  snapshotSubmittedApplication,
} from '@autopilot/sending';
import { checkSendCover } from '../send-approval/cover';
import type { AutoAttemptOptions, AutoAttemptService, IntentDecision } from './types';

const db = (tx: object): Tx => tx as Tx;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const SCHEME = 'Attempt ';
/** The settings the Auto preflight reads. Both default off and nothing here turns them on yet. */
const AUTO_SETTINGS = { useDraftedAnswers: false, schemaConfirmed: false } as const;
const TO_REVIEW = { kind: 'move', event: 'demote_lane', reason: 'lane_policy' } as const;
/** A move of the send stage, made in the runner's name. */
const runnerMove = (
  tx: Tx,
  applicationId: string,
  move: Parameters<typeof applySendMove>[3],
  codes?: readonly string[],
): Promise<unknown> => applySendMove(tx, applicationId, 'worker:auto_runner', move, codes);

function unauthorized(): AppError {
  return new AppError('unauthenticated', 'Authentication required');
}

function tokenOf(authorization: string | undefined): ParsedAttemptToken {
  if (authorization === undefined || !authorization.startsWith(SCHEME)) throw unauthorized();
  const parsed = parseAttemptToken(authorization.slice(SCHEME.length));
  if (parsed === null) throw unauthorized();
  return parsed;
}

interface Loaded {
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
async function loadApplication(
  tx: Tx,
  userId: string,
  applicationId: string,
  opts: AutoAttemptOptions,
  atClick = false,
): Promise<Loaded> {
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
class Refused extends AppError {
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

/** Applies `start_submit` through the state machine, stamping the approval that covered the send (D2). */
async function startSubmit(tx: Tx, applicationId: string, approvalId: string): Promise<void> {
  try {
    await applyTransition(tx, {
      applicationId,
      event: 'start_submit',
      actor: 'worker:auto_runner',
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
async function routeOpen(
  opts: AutoAttemptOptions,
  tx: object,
  app: Pick<Loaded, 'ats' | 'applyUrl'>,
  userId: string,
): Promise<boolean> {
  try {
    if (isFixtureHost(new URL(app.applyUrl))) return await opts.autoAvailable(userId);
    return (await opts.sendRouteAllows(tx, app.ats)).allowed;
  } catch {
    return false;
  }
}

/**
 * T-959: a pilot run that went wrong resets the system's watched count. The definer does nothing
 * for anyone but the pilot owner. After the click, anything but a confirmed submit or a stopped
 * challenge is unclear.
 */
async function flagPilotRun(
  tx: Tx,
  settled: { readonly attemptId: string; readonly hadIntent: boolean },
  outcome: string,
  anomaly: boolean,
): Promise<void> {
  const verdict = anomaly
    ? ('wrong_submit' as const)
    : settled.hadIntent && outcome !== 'submitted' && outcome !== 'challenge'
      ? ('unclear' as const)
      : null;
  if (verdict !== null)
    await flagPilotAttempt(tx, settled.attemptId, verdict, currentOrigin().traceId);
}

async function killed(opts: AutoAttemptOptions, tx: object): Promise<boolean> {
  try {
    return await opts.autoKilled(tx);
  } catch {
    return true; // unreadable means on: fail closed
  }
}

export function createAutoAttemptService(opts: AutoAttemptOptions): AutoAttemptService {
  const now = opts.now ?? (() => new Date());

  async function bundle(authorization: string | undefined, traceId: string): Promise<AutoBundle> {
    const token = tokenOf(authorization);
    const claimed = await opts.db.withUserTx(token.userId, (tx) => claimBundle(db(tx), token));
    if (claimed === null) throw unauthorized();
    try {
      return await buildBundle(claimed, traceId);
    } catch (err) {
      if (err instanceof Refused) {
        // Record why, so the workflow can send the application to One-tap with the reasons.
        // The attempt is single use either way; a failure to record leaves it to expire.
        await opts.db
          .withUserTx(token.userId, (tx) =>
            settleWithToken(db(tx), token, {
              outcome: 'refused',
              challenge: null,
              endHost: null,
              filled: 0,
              needsYou: 0,
              issues: 0,
              reasons: [...err.reasons],
            }),
          )
          .catch(() => null);
      }
      throw err;
    }
  }

  async function buildBundle(
    claimed: { userId: string; applicationId: string; attemptId: string; targetHost: string },
    traceId: string,
  ): Promise<AutoBundle> {
    const { userId, applicationId, attemptId, targetHost } = claimed;

    const key = await opts.keys.get(userId);
    const built = await opts.db.withUserTx(userId, async (t) => {
      const tx = db(t);
      if (await killed(opts, tx)) {
        throw new Refused(['kill_switch'], 'Auto is not available');
      }
      const app = await loadApplication(tx, userId, applicationId, opts);
      if (!(await routeOpen(opts, tx, app, userId))) {
        throw new Refused(['auto_off'], 'Auto is not available');
      }
      // T-956: a deferred send stays put until its day comes; an attempt queued earlier gets nothing.
      if (app.state !== 'auto_ready' || app.lane !== 'auto' || app.waiting) {
        throw new Refused(['not_ready'], 'Application is not ready');
      }
      if (new URL(app.applyUrl).host.toLowerCase() !== targetHost.toLowerCase()) {
        throw new Refused(['host_changed'], 'Target changed');
      }
      const { plan, ctx } = await planWithContext(tx, userId, applicationId, app.schema, key);
      const pre = autoPreflight(app.schema, ctx, plan, AUTO_SETTINGS);
      if (!pre.ok) {
        throw new Refused(pre.reasons, 'Auto preflight failed');
      }
      return { app, plan: pre.plan };
    });

    const files: AutoBundle['files'] = [];
    for (const op of built.plan.ops) {
      if (op.kind !== 'attach') continue;
      const file = await opts.readFile(userId, op.file.fileId);
      if (file === null || file.bytes.byteLength > MAX_FILE_BYTES) {
        throw new Refused(['file_unavailable'], 'A file is not available');
      }
      files.push({
        ref: op.signature,
        name: file.name,
        mimeType: file.mimeType,
        contentBase64: Buffer.from(file.bytes).toString('base64'),
      });
    }
    return {
      attemptId,
      applicationId,
      ats: built.app.ats,
      applyUrl: built.app.applyUrl,
      targetHost,
      traceId,
      plan: toFillPlan(FillPlanSchema.parse(built.plan)) as unknown as Record<string, unknown>,
      files,
    };
  }

  async function submitIntent(authorization: string | undefined): Promise<IntentDecision> {
    const token = tokenOf(authorization);
    // The user id in the token is a claim until the attempt row confirms it. KMS is I/O, so the key
    // is fetched before the transaction (the plan decrypt needs it), but only for the verified
    // attempt's user, never for an unchecked claim (CO-19, TM-KEY-02).
    const verified = await opts.db.withUserTx(token.userId, (t) =>
      peekAttempt(db(t), token, 'bundle_served'),
    );
    if (verified === null) throw unauthorized();
    const key = await opts.keys.get(verified.userId);
    return opts.db.withUserTx(token.userId, async (t) => {
      const tx = db(t);
      const attempt = await peekAttempt(tx, token, 'bundle_served');
      if (attempt === null) throw unauthorized();
      const { userId, applicationId } = attempt;
      const at = now();
      // D10 lock order: the approval row first, then the application row.
      const cover = await coverSend(tx, userId, applicationId, at);
      const facts = await loadSubmitFacts(tx, userId, applicationId); // locks the application
      if (facts === null || facts.state !== 'auto_ready') return refusal('not_ready');
      if (await killed(opts, tx)) return refusal('kill_switch');
      const review = async (): Promise<IntentDecision> => {
        await runnerMove(tx, applicationId, TO_REVIEW);
        return refusal(cover.covered ? 'lane_not_auto' : 'approval_not_covered');
      };
      const app = await loadApplication(tx, userId, applicationId, opts, true).catch(
        (err: unknown) => {
          if (err instanceof Refused) return null;
          throw err;
        },
      );
      // The form or the target can no longer be used: nothing to place, the person looks at it.
      if (app === null) return review();
      // T-956: `defer_send` moved this send to a later day; nothing goes out before it.
      if (app.waiting) return refusal('not_ready');
      // T-959: the per-system switch is read again here, at the click.
      const available = await routeOpen(opts, tx, app, userId);
      const { plan, ctx } = await planWithContext(tx, userId, applicationId, app.schema, key);
      const pre = autoPreflight(app.schema, ctx, plan, AUTO_SETTINGS);
      const placement = await placeSend(tx, {
        userId,
        applicationId,
        at,
        target: app,
        facts,
        cover,
        routeOpen: available,
        form: laneFormFacts(app.schema, ctx, plan),
        readyAdapters: new Set(opts.adapters.map((a) => a.ats)),
        allowFixtureHosts: opts.allowFixtureHosts === true,
      });
      const move = sendStageMove(placement);
      if (move.kind !== 'send') {
        await runnerMove(
          tx,
          applicationId,
          move,
          placement.reasons.map((r) => r.code),
        );
        return refusal(cover.covered ? 'lane_not_auto' : 'approval_not_covered');
      }
      // A plan that no longer passes the preflight is for the person to look at. `send` is never
      // placed without cover; the check keeps that true whatever the rules become.
      if (!pre.ok || !cover.covered) return review();

      if ((await beginSubmitIntent(tx, token)) === null) throw unauthorized();
      await startSubmit(tx, applicationId, cover.approvalId);
      return { allowed: true as const, policyVersion: placement.policyVersion };
    });
  }

  async function result(
    authorization: string | undefined,
    body: Parameters<AutoAttemptService['result']>[1],
  ): Promise<void> {
    const token = tokenOf(authorization);
    // The data key is I/O: fetch it before the transaction. Only a submit needs it (snapshot), and
    // only one that passed the click gate: the token's user id is a claim until the attempt row
    // confirms it, so no key is requested for an unverified token (CO-19, TM-KEY-02). A submit
    // report without that attempt state is stored as an anomaly below and needs no key.
    const gate =
      body.outcome === 'submitted'
        ? await opts.db.withUserTx(token.userId, (t) => peekAttempt(db(t), token, 'submit_intent'))
        : null;
    const key = gate === null ? null : await opts.keys.get(gate.userId);
    await opts.db.withUserTx(token.userId, async (t) => {
      const tx = db(t);
      // A "submitted" report is believed only after the click gate passed for this attempt.
      const clicked =
        body.outcome === 'submitted' && (await peekAttempt(tx, token, 'submit_intent'));
      // A submit report that never passed the click gate is an anomaly (a bug or a compromised
      // container): the employer may already have the application, so it is stored as its own
      // refusal, audited, and never retried (the orchestrator reads the reason).
      const anomaly = body.outcome === 'submitted' && !clicked;
      const stored = anomaly
        ? { ...body, outcome: 'refused' as const, reasons: ['submit_without_intent' as const] }
        : body;
      const settled = await settleWithToken(tx, token, stored);
      if (settled === null) throw unauthorized();
      await recordRunnerTrace(tx, {
        userId: settled.userId,
        applicationId: settled.applicationId,
        outcome: stored.outcome,
        challengeDetected: stored.outcome === 'challenge' || stored.challenge !== null,
        startedAt: (await attemptStartedAt(tx, settled.attemptId)) ?? now(),
      });
      if (anomaly)
        await writeAudit(tx, {
          userId: settled.userId,
          actor: 'system:auto_runner',
          action: 'application.submit.anomaly',
          target: { type: 'application', id: settled.applicationId },
        });
      await flagPilotRun(tx, settled, stored.outcome, anomaly);
      if (stored.outcome !== 'submitted') return;
      // The gate opened after the pre-check above (a concurrent click): no key was fetched, so
      // the snapshot cannot be written. Roll back and let the runner report again.
      if (key === null) throw new AppError('conflict', 'Try again');
      const app = await loadAutoApplication(tx, settled.userId, settled.applicationId);
      await snapshotSubmittedApplication(
        tx,
        settled.userId,
        settled.applicationId,
        app?.formSchemaId ?? null,
        key,
      );
      await applyTransition(tx, {
        applicationId: settled.applicationId,
        event: 'submit_succeeded',
        actor: 'worker:auto_runner',
        trace: currentOrigin(),
      });
      await writeAudit(tx, {
        userId: settled.userId,
        actor: 'system:auto_runner',
        action: 'application.submit.auto',
        target: { type: 'application', id: settled.applicationId },
      });
    });
  }

  return { bundle, submitIntent, result };
}

function refusal(
  reason: 'kill_switch' | 'lane_not_auto' | 'approval_not_covered' | 'not_ready',
): IntentDecision {
  return { allowed: false, reason };
}
