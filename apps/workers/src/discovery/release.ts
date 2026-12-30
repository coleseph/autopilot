/** Giving a deferred board back (T-950 §D4, T-823), kept apart from tick.ts for its length. */
import { holdHost, releaseBoardLease, type BoardLease, type Tx } from '@autopilot/db';

/**
 * Gives a board's lease back. When the shared budget said when the host is open again, the board
 * comes due then and no lane claims the host's other boards before that (T-950 §D4).
 */
export async function releaseWithDeferral(
  tx: Tx,
  lease: BoardLease,
  at: { host: string; worker: string; now: Date | null },
  deferral:
    | { readonly retryAtMs: number; readonly reason: 'paused' | 'hourly_cap' | 'waiting' }
    | undefined,
): Promise<void> {
  if (deferral === undefined) {
    await releaseBoardLease(tx, lease);
    return;
  }
  const until = new Date(deferral.retryAtMs);
  await releaseBoardLease(tx, lease, until);
  // T-823: a refresh abandoned in the host's line says nothing about the host: no hold.
  if (deferral.reason === 'waiting') return;
  await holdHost(tx, {
    hostKey: at.host,
    until,
    reason: deferral.reason === 'paused' ? 'budget_paused' : 'hourly_cap',
    setBy: at.worker,
    now: at.now,
  });
}
