/**
 * CO-16 safety: a posting the automatic scam score hides (flagged, not cleared by a reviewer) is
 * never filled, prepared or approved. Every path that would put the user's answers in front of that
 * posting asks here first and gets one 409 with the reason `posting_flagged`; the extension and the
 * web show it as a stop, not an error. The check reads the flag state only: no posting text, score
 * or signal code reaches the caller.
 */
import { AppError } from '@autopilot/contracts';
import { applicationPostingFlagged, type Tx } from '@autopilot/db';

export const postingFlaggedError = (): AppError =>
  new AppError('conflict', 'This posting is under review and cannot be filled', [
    { path: 'job', code: 'posting_flagged' },
  ]);

/** Inside the user's transaction: throws the 409 when the application's posting is flagged. */
export async function assertPostingNotFlagged(tx: Tx, applicationId: string): Promise<void> {
  if (await applicationPostingFlagged(tx, applicationId)) throw postingFlaggedError();
}
