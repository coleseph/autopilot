/**
 * T-759 AC 3: an attempt that finds its hiring system at the cap waits its turn. The cap itself is
 * held in the database (`takeRunnerSlot`, packages/db); this is only the waiting.
 *
 * The wait is not a failure and uses up neither of the attempt's two tries: nothing is demoted and
 * no press is asked for. While it waits the attempt holds no token, no task and no place, and
 * every new try loads the application, the person's setting and the kill switch again. Only after
 * CAP_WAIT_LIMIT_MS at the cap does it end as a launch that failed.
 */
export const CAP_WAIT_MS = 30_000;
export const CAP_WAIT_LIMIT_MS = 6 * 60 * 60_000;

export interface AtCap {
  readonly kind: 'at_cap';
}

export async function launchInTurn<T extends { readonly kind: string }>(
  ctl: { sleep(ms: number): Promise<void> },
  n: number,
  /** One try. `tag` names its steps, so a later try never replays an earlier one's result. */
  launch: (tag: string) => Promise<T | AtCap>,
  onFirstWait: () => void,
): Promise<Exclude<T, AtCap> | { readonly kind: 'launch_failed' }> {
  const tries = Math.floor(CAP_WAIT_LIMIT_MS / CAP_WAIT_MS);
  for (let w = 0; w <= tries; w += 1) {
    const launched = await launch(w === 0 ? String(n) : `${String(n)}_w${String(w)}`);
    if (launched.kind !== 'at_cap') return launched as Exclude<T, AtCap>;
    if (w === 0) onFirstWait();
    if (w < tries) await ctl.sleep(CAP_WAIT_MS);
  }
  return { kind: 'launch_failed' };
}
