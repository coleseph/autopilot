/** T-824: the loop every processing step runs in. */
import { describe, expect, it } from 'vitest';
import { drain, halves, keyedTurns, type DrainOptions } from './drain.js';

type Unit = readonly number[];
const tick = () => new Promise((resolve) => setImmediate(resolve));

/** Jobs 0 to `size`, four to a unit; `process` takes them out of the queue. */
function queueOf(size: number, over: Partial<DrainOptions<Unit>> = {}) {
  const waiting = new Set(Array.from({ length: size }, (_, i) => i));
  const aside: number[] = [];
  const options: DrainOptions<Unit> = {
    list: () => {
      const ids = [...waiting].filter((id) => !aside.includes(id));
      const units: number[][] = [];
      for (let i = 0; i < ids.length; i += 4) units.push(ids.slice(i, i + 4));
      return Promise.resolve(units);
    },
    process: async (unit) => {
      await tick();
      for (const id of unit) waiting.delete(id);
      return unit.length;
    },
    split: halves,
    setAside: (unit) => {
      aside.push(...unit);
      return Promise.resolve();
    },
    width: 3,
    budgetMs: 10_000,
    ...over,
  };
  return { waiting, aside, options };
}

describe('T-824 drain', () => {
  it('empties the queue and counts every job, with several claimers at once', async () => {
    const q = queueOf(50);
    expect(await drain(q.options)).toMatchObject({ done: 50, setAside: 0, drained: true });
    expect(q.waiting.size).toBe(0);
  });

  it('sets aside only the job that fails on its own', async () => {
    const q = queueOf(16);
    const { process } = q.options;
    const s = await drain({
      ...q.options,
      process: (unit) =>
        unit.includes(5) ? Promise.reject(new Error('job 5 is broken')) : process(unit),
    });
    expect(s).toMatchObject({ done: 15, setAside: 1, drained: true });
    expect(s.lastError).toEqual(new Error('job 5 is broken'));
    expect(q.aside).toEqual([5]);
  });

  it('looks again after a window whose work another worker had already done', async () => {
    // The other worker finished 0 to 3 after we listed them, and could not take 4 to 7 because we
    // still held their company: it stops, so nobody else will come for them in this run.
    const q = queueOf(8);
    const { list, process } = q.options;
    let lists = 0;
    const s = await drain({
      ...q.options,
      list: async () => {
        lists += 1;
        if (lists > 1) return list();
        for (const id of [0, 1, 2, 3]) q.waiting.delete(id);
        return [[0, 1, 2, 3]];
      },
      process: (unit) => (unit.includes(0) ? Promise.resolve(0) : process(unit)),
    });
    expect(s).toMatchObject({ done: 4, drained: true });
    expect(q.waiting.size).toBe(0);
  });

  it('stops when the same work stays with another worker', async () => {
    const q = queueOf(8);
    let lists = 0;
    const s = await drain({
      ...q.options,
      list: () => {
        lists += 1;
        return q.options.list();
      },
      process: () => Promise.resolve(0),
    });
    expect(s).toMatchObject({ done: 0, drained: true });
    expect(lists).toBe(2);
  });

  it('tries a deadlocked unit again whole, and sets nothing aside', async () => {
    const q = queueOf(4);
    const { process } = q.options;
    let calls = 0;
    const s = await drain({
      ...q.options,
      process: (unit) => {
        calls += 1;
        // As drizzle wraps it: the Postgres code is on the cause.
        return calls === 1
          ? Promise.reject(new Error('Failed query', { cause: { code: '40P01' } }))
          : process(unit);
      },
    });
    expect(s).toMatchObject({ done: 4, setAside: 0 });
    expect(calls).toBe(2);
  });

  it('gives up when everything fails, so a database that is down ends the run', async () => {
    const q = queueOf(400, {
      process: () => Promise.reject(new Error('connection refused')),
      maxFailures: 5,
    });
    await expect(drain(q.options)).rejects.toThrow('connection refused');
  });

  it('works past a long run of jobs that cannot be written, in the same run', async () => {
    // Everything listed first is bad, for more than the failure limit and more than a whole window.
    const q = queueOf(100);
    const { list, process } = q.options;
    const s = await drain({
      ...q.options,
      list: async () => (await list()).slice(0, 5),
      process: (unit) =>
        unit.some((id) => id < 60)
          ? Promise.reject(new Error('Failed query', { cause: { code: '22P02' } }))
          : process(unit),
      maxFailures: 5,
    });
    expect(s).toMatchObject({ done: 40, setAside: 60, drained: true });
  });

  it.each(['08006', '53300', '57P01', 'ECONNREFUSED', 'EPIPE', '42501'])(
    'gives up on %s, which is not about one job',
    async (code) => {
      const q = queueOf(400, {
        process: () => Promise.reject(new Error('Failed query', { cause: { code } })),
        maxFailures: 5,
      });
      await expect(drain(q.options)).rejects.toThrow('Failed query');
    },
  );

  it('stops when the time is up or the scheduler aborts, and says work is left', async () => {
    let clock = 0;
    const late = queueOf(40, { width: 1, budgetMs: 3, now: () => clock });
    const { process } = late.options;
    const s = await drain({
      ...late.options,
      process: (unit) => {
        clock += 1;
        return process(unit);
      },
    });
    expect(s).toMatchObject({ done: 12, drained: false });

    const stop = new AbortController();
    stop.abort();
    const aborted = queueOf(8, { signal: stop.signal });
    expect(await drain(aborted.options)).toMatchObject({ done: 0, drained: false });
  });

  it('ends when another worker holds everything that is listed', async () => {
    const q = queueOf(8, { process: () => Promise.resolve(0) });
    expect(await drain(q.options)).toMatchObject({ done: 0, drained: true });
  });
});

describe('T-824 keyedTurns', () => {
  it('runs one at a time per key, in order, and different keys together', async () => {
    const inTurn = keyedTurns();
    const log: string[] = [];
    let finishA = () => {};
    const work = (name: string, keys: string[], until: Promise<void> = Promise.resolve()) =>
      inTurn(keys, async () => {
        log.push(`${name} starts`);
        await until;
        log.push(`${name} ends`);
      });
    const a = work('a', ['x'], new Promise((resolve) => (finishA = resolve)));
    const b = work('b', ['x', 'y']);
    await work('c', ['z']);
    expect(log).toEqual(['a starts', 'c starts', 'c ends']);
    finishA();
    await Promise.all([a, b]);
    expect(log.slice(3)).toEqual(['a ends', 'b starts', 'b ends']);
  });

  it('a failed turn does not block the next one', async () => {
    const inTurn = keyedTurns();
    const failed = inTurn(['x'], () => Promise.reject(new Error('no')));
    const next = inTurn(['x'], () => Promise.resolve('yes'));
    await expect(failed).rejects.toThrow('no');
    await expect(next).resolves.toBe('yes');
  });
});
