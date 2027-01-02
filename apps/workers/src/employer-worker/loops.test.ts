/** T-968 part 4c: a round that fails is reported by class and never ends the loop. */
import { currentOrigin } from '@autopilot/observability';
import { describe, expect, it } from 'vitest';
import { employerLoop } from './loops.js';

interface Line {
  readonly msg: string;
  readonly fields: Record<string, unknown>;
}
function recorder() {
  const lines: Line[] = [];
  const add = (msg: string, fields: object = {}) => {
    lines.push({ msg, fields: { ...fields } });
  };
  return { lines, log: { info: add, error: add } };
}

describe('employerLoop', () => {
  it('goes on after a failed round, each with a trace of its own, and quotes nothing', async () => {
    const abort = new AbortController();
    const { lines, log } = recorder();
    const traces: string[] = [];
    await employerLoop(
      {
        task: 'employer_listing',
        everyMs: 1,
        round: () => {
          traces.push(currentOrigin().traceId);
          if (traces.length === 1) return Promise.reject(new TypeError('salary of job 7'));
          if (traces.length === 3) abort.abort();
          return Promise.resolve(traces.length === 2 ? 4 : 0);
        },
      },
      abort.signal,
      log,
    );
    expect(new Set(traces).size).toBe(3);
    expect(lines.map((l) => l.fields)).toEqual([
      { component: 'employer_listing', outcome: 'failed', errorCode: 'TypeError' },
      { component: 'employer_listing', outcome: 'ok', count: 4 },
    ]);
    expect(JSON.stringify(lines)).not.toContain('salary');
  });

  it('stops at once while it waits for the next round', async () => {
    const abort = new AbortController();
    let rounds = 0;
    const loop = employerLoop(
      {
        task: 'employer_verification',
        everyMs: 60 * 60_000,
        round: () => {
          rounds += 1;
          setTimeout(() => {
            abort.abort();
          }, 5);
          return Promise.resolve(0);
        },
      },
      abort.signal,
      recorder().log,
    );
    await loop;
    expect(rounds).toBe(1);
  });
});
