/** T-866 D2: the word lists are loaded once, kept when a reload fails, and absent when the first load fails. */
import { describe, expect, it, vi } from 'vitest';
import { createWordsHolder, LEXICON_MAX_AGE_MS, LEXICON_RETRY_MS } from './lexicon-load';

const rows = { titles: [{ id: 'a', title: 'Welder', canonicalTitle: null }], places: [] };

function rig() {
  const clock = { ms: 1_000 };
  const calls = { loads: 0, failures: 0 };
  let fail = false;
  const holder = createWordsHolder({
    load: () => {
      calls.loads += 1;
      return fail ? Promise.reject(new Error('down')) : Promise.resolve(rows);
    },
    failed: () => {
      calls.failures += 1;
    },
    now: () => clock.ms,
  });
  return { holder, clock, calls, breakIt: (on: boolean) => (fail = on) };
}

describe('T-866 the word lists holder', () => {
  it('loads on the first message, once, however many ask at the same time', async () => {
    const r = rig();
    const [a, b] = await Promise.all([r.holder.get(), r.holder.get()]);
    expect(a).not.toBeNull();
    expect(b).toBe(a);
    expect(r.calls.loads).toBe(1);
    expect(a?.lexicon.titles.size).toBeGreaterThan(0);
  });

  it('has no lists when the first load fails, tells, and waits before it tries again', async () => {
    const r = rig();
    r.breakIt(true);
    expect(await r.holder.get()).toBeNull();
    expect(r.calls).toEqual({ loads: 1, failures: 1 });
    expect(await r.holder.get()).toBeNull();
    expect(r.calls.loads).toBe(1);
    r.clock.ms += LEXICON_RETRY_MS;
    r.breakIt(false);
    expect(await r.holder.get()).not.toBeNull();
  });

  it('reloads in the background after a day and keeps the old lists when that fails', async () => {
    const r = rig();
    const first = await r.holder.get();
    r.clock.ms += LEXICON_MAX_AGE_MS;
    r.breakIt(true);
    expect(await r.holder.get()).toBe(first);
    await vi.waitFor(() => {
      expect(r.calls).toEqual({ loads: 2, failures: 1 });
    });
    expect(await r.holder.get()).toBe(first);
    expect(r.calls.loads).toBe(2);
  });
});
