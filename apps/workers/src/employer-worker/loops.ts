/**
 * The employer worker's loops (T-968 part 4c). Each runs one round, waits, and runs the next, for as long
 * as the process lives. A round that throws is logged by class and the next one comes as usual: every step
 * of both ticks is its own short transaction, so a round that stopped half way is taken up again. Two
 * processes may run side by side during a deploy: the claims skip what the other one holds.
 */
import type { SystemTask } from '@autopilot/contracts';
import { withSystemTrace, type Logger } from '@autopilot/observability';

export interface EmployerLoop {
  readonly task: Extract<SystemTask, 'employer_listing' | 'employer_verification'>;
  readonly everyMs: number;
  /** One round; returns how many jobs or claims it took up. */
  readonly round: () => Promise<number>;
}

/** Resolves after `ms`, or at once when the process is told to stop. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done);
  });
}

/** Ends when `signal` aborts, after the round that is running. */
export async function employerLoop(
  loop: EmployerLoop,
  signal: AbortSignal,
  log: Pick<Logger, 'info' | 'error'>,
): Promise<void> {
  while (!signal.aborted) {
    try {
      const count = await withSystemTrace(loop.task, loop.round);
      if (count > 0) log.info('employer round', { component: loop.task, count, outcome: 'ok' });
    } catch (err) {
      // The class only: a driver error can quote what the query carried.
      log.error('employer round failed', {
        component: loop.task,
        outcome: 'failed',
        errorCode: err instanceof Error ? err.name : 'unknown',
      });
    }
    await pause(loop.everyMs, signal);
  }
}
