/**
 * T-759 AC 3: an attempt that finds its hiring system at the cap waits its turn. The cap itself is
 * held in the database (`takeRunnerSlot`, packages/db); this is only the waiting.
 *
 * The wait is not a failure and uses up neither of the attempt's two tries: nothing is demoted and
 * no press is asked for. While it waits the attempt holds no token, no task and no place, and
 * every new try loads the application, the person's setting and the kill switch again. Only after
 * CAP_WAIT_LIMIT_MS at the cap does it end as a launch that failed.
 */
import { takeRunnerSlot, type DataAccess } from '@autopilot/db';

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

/**
 * Stops the attempt's task, then gives its place back. The place goes back only when the release
 * call returned (so the task is stopped) and a task was known; a failed StopTask, or a replay that
 * never saw the task (`none`), leaves the place to lapse at `held_until`, never while the task may
 * still run.
 */
export async function releaseAndFree(
  ctl: { step<T>(name: string, fn: () => Promise<T>): Promise<T> },
  n: number,
  launched: { readonly attemptId: string; readonly taskArn: string },
  release: (ref: { attemptId: string; taskArn: string }) => Promise<void>,
  free: (attemptId: string) => Promise<void>,
): Promise<void> {
  const stopped = await ctl.step(`release_${String(n)}`, () =>
    release({ attemptId: launched.attemptId, taskArn: launched.taskArn }).then(
      () => true,
      () => false,
    ),
  );
  if (stopped && launched.taskArn !== 'none')
    await ctl.step(`free_${String(n)}`, () => free(launched.attemptId));
}

/** Polls once a step at each delay, sleeping between, until a poll says `done` or the last one ran. */
export async function pollUntilDone<T extends { readonly kind: string }>(
  ctl: {
    step<R>(name: string, fn: () => Promise<R>): Promise<R>;
    sleep(ms: number): Promise<void>;
  },
  n: number,
  delays: readonly number[],
  first: T,
  poll: (last: boolean) => Promise<T>,
): Promise<T> {
  let polled = first;
  for (let i = 0; i <= delays.length; i += 1) {
    polled = await ctl.step(`poll_${String(n)}_${String(i)}`, () => poll(i === delays.length));
    if (polled.kind === 'done') break;
    const delay = delays[i];
    if (delay !== undefined) await ctl.sleep(delay);
  }
  return polled;
}

/** Takes a place and runs `issue` in the same transaction; false, with nothing issued, at the cap. */
export async function issueInSlot(
  tx: Parameters<Parameters<DataAccess['withSystemTx']>[1]>[0],
  vendor: string,
  attemptId: string,
  issue: () => Promise<unknown>,
): Promise<boolean> {
  if (!(await takeRunnerSlot(tx, vendor, attemptId))) return false;
  await issue();
  return true;
}
