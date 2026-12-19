/**
 * Inbox worker wiring (T-504). Outbox topics `gmail.sync`, `gmail.undo` and `gmail.disconnect`
 * are delivered to the Gmail worker from @autopilot/inbox; `pollGmail` is the polling fallback
 * and watch-renewal tick (run every few minutes). This process is the only holder of decrypt
 * on the Gmail credentials key (TM-INB-01).
 */
import type { GmailWorker } from '@autopilot/inbox';
import type { OutboxHandlers } from '../workflows/dispatcher.js';

/** Outbox attempts before a failing revoke gives up and purges anyway. */
export const GMAIL_REVOKE_ATTEMPTS = 3;

export function gmailHandlers(worker: GmailWorker): OutboxHandlers {
  return {
    'gmail.sync': async (m) => {
      await worker.sync(m.payload.userId, m.payload.historyId);
    },
    'gmail.undo': async (m) => {
      await worker.undo(m.payload.userId, m.payload.emailEventId);
    },
    'gmail.disconnect': async (m) => {
      // claimOutbox counts this delivery in `attempts`, so it is this delivery's number.
      await worker.disconnect(m.payload.userId, m.attempts, GMAIL_REVOKE_ATTEMPTS);
    },
  };
}

export function pollGmail(worker: GmailWorker, limit = 50): Promise<number> {
  return worker.pollDue(limit);
}
