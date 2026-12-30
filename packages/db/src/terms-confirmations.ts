/**
 * What the API and the workers may read of a person's confirmations of the terms register (T-953,
 * docs/design/T-953.md D4). The table has no grant for any of their roles; terms_active_confirmations()
 * returns a row only while it is not withdrawn and its confirmer is still active and still holds
 * terms_confirmer. A row that does not parse as a TermsConfirmation is dropped: no confirmation is
 * one click, so a row that cannot be understood must never count.
 */
import { sql } from 'drizzle-orm';
import { TermsConfirmationSchema, type TermsConfirmation } from '@autopilot/contracts';
import type { Tx } from './tx.js';

export async function listActiveTermsConfirmations(tx: Tx): Promise<TermsConfirmation[]> {
  const res = await tx.execute<{
    system: string;
    employer: string | null;
    entry_hash: string;
    capacity: string;
    confirmed_by: string;
  }>(sql`select * from terms_active_confirmations()`);
  const out: TermsConfirmation[] = [];
  for (const r of res.rows) {
    const parsed = TermsConfirmationSchema.safeParse({
      system: r.system,
      employer: r.employer,
      entryHash: r.entry_hash,
      capacity: r.capacity,
      confirmedBy: r.confirmed_by,
      withdrawnAt: null,
    });
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

/**
 * SubmitGate's read (watchdog condition 3): an error or a timeout is "no confirmations", so the
 * send is one click. Nothing is cached, so an `auto_allowed` answer is never remembered past one call.
 */
export async function confirmationsOrNone(
  read: () => Promise<TermsConfirmation[]>,
  timeoutMs: number,
): Promise<TermsConfirmation[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const none = new Promise<TermsConfirmation[]>((resolve) => {
    timer = setTimeout(() => {
      resolve([]);
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      Promise.resolve()
        .then(read)
        .catch((): TermsConfirmation[] => []),
      none,
    ]);
  } finally {
    clearTimeout(timer);
  }
}
