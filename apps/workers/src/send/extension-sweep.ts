/**
 * T-957 (D6): browser sends nobody reported on. A browser can close between the server's go-ahead
 * and the report, so once a minute this pass settles every attempt that has been silent for 15 minutes:
 *
 * - past the go-ahead: the form may have been sent. The application goes to the person as "check this
 *   one" and is never sent again;
 * - before it: nothing was sent. The attempt expires and the application waits for the browser as
 *   before. `next` in the API counts these and stops after three.
 *
 * Every settlement is its own transaction under that person's scope, and reads the attempt again.
 */
import {
  attemptStartedAt,
  closeAttempt,
  finishUnconfirmedSend,
  getAttempt,
  listSilentExtensionAttempts,
  type DataAccess,
} from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';

const SILENT_MINUTES = 15;
const PER_PASS = 200;

export interface ExtensionSweepDeps {
  readonly data: DataAccess;
  readonly log: { info(event: string, fields: Record<string, unknown>): void };
}

export interface ExtensionSweepResult {
  /** Handed to the person: the send was never confirmed. */
  readonly unclear: number;
  /** Ended before anything was sent. */
  readonly expired: number;
}

export async function runExtensionSweep(deps: ExtensionSweepDeps): Promise<ExtensionSweepResult> {
  const { data } = deps;
  const silent = await data.withSystemTx(
    { scope: 'extension_sends', reason: 'silent browser sends', trace: currentOrigin() },
    (tx) => listSilentExtensionAttempts(tx, { ageMinutes: SILENT_MINUTES, limit: PER_PASS }),
  );
  const done = { unclear: 0, expired: 0 };
  for (const { userId, attemptId } of silent) {
    const ended = await data.withUserTx(userId, async (tx) => {
      const attempt = await getAttempt(tx, attemptId);
      const to = await closeAttempt(tx, attemptId, {
        outcome: attempt?.state === 'submit_intent' ? 'unclear' : 'lost',
      });
      if (attempt === null || to !== 'settled') return to;
      await finishUnconfirmedSend(tx, {
        userId,
        applicationId: attempt.applicationId,
        attemptId,
        outcome: 'unclear',
        startedAt: (await attemptStartedAt(tx, attemptId)) ?? new Date(),
        trace: currentOrigin(),
      });
      return to;
    });
    if (ended === 'settled') done.unclear += 1;
    else if (ended === 'expired') done.expired += 1;
  }
  if (silent.length > 0) deps.log.info('extension_send.swept', { ...done });
  return done;
}
