/**
 * The Auto runner's attempt API (T-409 sections 6 and 7, docs/design/T-409.md).
 *
 * - The token is `Authorization: Attempt <token>`; its user id opens that user's RLS scope and the
 *   hash must match (packages/db auto-attempts). Every failure is the same 401.
 * - `bundle`: single use. Claims the attempt, then re-reads everything a run needs under the
 *   user's RLS and re-runs `autoPreflight`; anything that fails stops the attempt before the
 *   runner holds a value. KMS and file reads are I/O, so they happen outside transactions (T-102).
 * - `submitIntent`: the click gate (`gate.ts`), in one transaction. Only a `send` marks the attempt `submit_intent` and applies `start_submit`
 *   through the state machine. Any other placement moves the application in the same transaction:
 *   it waits until tomorrow, is skipped, or goes to the person's review. A stale attempt, the kill
 *   switch and a wait that has not ended change nothing.
 * - `result`: settles the attempt with a closed-shape result. The workflow applies the outcome.
 */
import { AppError, type AutoBundle, type AutoCheckClass } from '@autopilot/contracts';
import type { UserKey } from '@autopilot/crypto';
import {
  applyTransition,
  beginSubmitIntent,
  claimBundle,
  loadAutoApplication,
  parseAttemptToken,
  attemptStartedAt,
  flagPilotAttempt,
  recordPlainAddressUsed,
  recordRunnerTrace,
  peekAttempt,
  settleWithToken,
  type ParsedAttemptToken,
  type Tx,
} from '@autopilot/db';
import { currentOrigin, writeAudit } from '@autopilot/observability';
import { mailAddressRefused } from '../fill/metrics';
import { snapshotSubmittedApplication } from '../fill/snapshot';
import { buildBundle } from './bundle';
import { checkToReview, decideSend, Refused, startSubmit } from './gate';
import type { AutoAttemptOptions, AutoAttemptService, IntentDecision } from './types';

const db = (tx: object): Tx => tx as Tx;
const SCHEME = 'Attempt ';

function unauthorized(): AppError {
  return new AppError('unauthenticated', 'Authentication required');
}

function tokenOf(authorization: string | undefined): ParsedAttemptToken {
  if (authorization === undefined || !authorization.startsWith(SCHEME)) throw unauthorized();
  const parsed = parseAttemptToken(authorization.slice(SCHEME.length));
  if (parsed === null) throw unauthorized();
  return parsed;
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

/** Stores a send that went through: the address used, the snapshot, the state and the audit. */
async function recordSent(
  tx: Tx,
  settled: { readonly userId: string; readonly applicationId: string },
  plainAddressUsed: boolean,
  key: UserKey,
): ReturnType<typeof recordPlainAddressUsed> {
  const app = await loadAutoApplication(tx, settled.userId, settled.applicationId);
  // Before the snapshot, which keeps what was sent. Only a send that went through proves that the
  // form takes the plain address, so nothing is noted for any other outcome.
  const plain = plainAddressUsed
    ? await recordPlainAddressUsed(tx, settled.userId, settled.applicationId)
    : null;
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
  return plain;
}

export function createAutoAttemptService(opts: AutoAttemptOptions): AutoAttemptService {
  const now = opts.now ?? (() => new Date());

  async function bundle(authorization: string | undefined, traceId: string): Promise<AutoBundle> {
    const token = tokenOf(authorization);
    const claimed = await opts.db.withUserTx(token.userId, (tx) => claimBundle(db(tx), token));
    if (claimed === null) throw unauthorized();
    try {
      return await buildBundle(opts, claimed, traceId);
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

  async function submitIntent(
    authorization: string | undefined,
    checkClass: AutoCheckClass,
  ): Promise<IntentDecision> {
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
      const decision = await decideSend(opts, tx, {
        userId,
        applicationId,
        key,
        at: now(),
        // T-1022: the switch read here, in this transaction, decides; the early answer in the
        // bundle decides nothing. Only an exact `true` lets a page with an invisible check be
        // clicked. Refused before the intent is marked and before the application moves on.
        before: (_app, route) =>
          Promise.resolve(
            checkClass === 'passive' && (route.passiveChecks as unknown) !== true
              ? ('passive_check_closed' as const)
              : null,
          ),
      });
      if (!decision.send) {
        // The person sends this one: the same move, in the same transaction that read the switch.
        if (decision.reason === 'passive_check_closed') await checkToReview(tx, applicationId);
        return { allowed: false as const, reason: decision.reason };
      }
      if ((await beginSubmitIntent(tx, token)) === null) throw unauthorized();
      await startSubmit(tx, applicationId, decision.approvalId);
      return { allowed: true as const, policyVersion: decision.policyVersion };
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
    const refused = await opts.db.withUserTx(token.userId, async (t) => {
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
      if (stored.outcome !== 'submitted') return null;
      // The gate opened after the pre-check above (a concurrent click): no key was fetched, so
      // the snapshot cannot be written. Roll back and let the runner report again.
      if (key === null) throw new AppError('conflict', 'Try again');
      return recordSent(tx, settled, stored.plainAddressUsed === true, key);
    });
    if (refused?.first === true) mailAddressRefused.add(1, { outcome: refused.way });
  }

  return { bundle, submitIntent, result };
}
