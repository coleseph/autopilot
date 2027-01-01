/** T-863 part 3 against real Postgres: every limit refuses in plain words, and saving and clearing go on. */
import { randomUUID } from 'node:crypto';
import { reply } from '@autopilot/core';
import { DATABASE_URL } from '@autopilot/db/testing';
import { describe, expect, it } from 'vitest';
import { Browser, COUNTABLE, startRig, TITLE, useStartDatabase } from '../../test/start-rig';

describe.skipIf(DATABASE_URL === undefined)('T-863 the start page API: limits (AC 3, 6, 7)', () => {
  const w = useStartDatabase();

  const WAYS = {
    tap: { set: { level: 'mid' } },
    panel: { remove: ['level'] },
    form: { set: { ...COUNTABLE, workType: ['permanent'] } },
    skip: { skip: ['clearance'] },
    decline: { decline: ['add_hybrid'] },
    again: {},
  };

  it('T-863 AC 6: past the visitor or the address limit every way of asking is refused, and saving, reading and clearing go on', async () => {
    for (const limits of [{ counts: 1 }, { addressCounts: 1 }]) {
      const { app, search } = await startRig(w.data, { limits });
      const b = new Browser(app);
      const first = await b.set(COUNTABLE);
      expect(first.answer.count).toEqual({ is: 'ok', fits: 120, depends: 340 });
      expect(first.answer.jobs).toMatchObject({ is: 'ok', jobs: [{ company: 'Acme' }, {}] });
      for (const [way, body] of Object.entries(WAYS)) {
        const res = await b.put(body);
        expect(res.status, way).toBe(200);
        expect(res.answer.count, way).toEqual({ is: 'refused', by: 'limit' });
        expect(res.answer.jobs, way).toEqual({ is: 'refused', by: 'limit' });
      }
      expect(search.counted).toHaveLength(1);
      expect(search.shown).toHaveLength(1);
      const state = (await b.get()).answer.state;
      expect(state).toMatchObject({ skipped: ['clearance'], declined: ['add_hybrid'] });
      expect(state.facts.workType?.value).toEqual(['permanent']);
      expect((await b.clear()).status).toBe(200);
      expect(await w.rows()).toEqual([]);
    }
    for (const of of ['counts', 'jobs'] as const)
      expect(reply({ is: 'limit', of })[0]?.text).toMatch(/sign up/iu);
  });

  it('T-863 AC 6: past the job limit no new job is shown, and counts go on', async () => {
    const { app, search } = await startRig(w.data, { limits: { jobs: 3 } });
    const b = new Browser(app);
    await b.set(COUNTABLE);
    const [one = '', two = ''] = search.sample;
    const [three, four] = [randomUUID(), randomUUID()];
    search.sample = [two, three, four];
    const some = (await b.set({ level: 'mid' })).answer;
    expect(some.jobs).toMatchObject({ is: 'ok', jobs: [{ id: two }, { id: three }] });
    search.sample = [four, randomUUID()];
    const none = (await b.set({ level: 'senior' })).answer;
    expect(none.jobs).toEqual({ is: 'refused', by: 'limit' });
    expect(none.count).toMatchObject({ is: 'ok' });
    search.sample = [one, two];
    expect((await b.put({})).answer.jobs).toMatchObject({ is: 'ok', jobs: [{ id: one }, {}] });
    search.sample = [];
    expect((await b.put({})).answer.jobs).toEqual({ is: 'ok', jobs: [] });
  });

  it('T-863 AC 7: a new visitor each time is held by the address, and another address is served', async () => {
    const { app } = await startRig(w.data, { limits: { addressCounts: 3, addressJobs: 1 } });
    const ask = (ip: string | null) => new Browser(app, ip).set(COUNTABLE);
    const seen = [];
    for (let i = 0; i < 5; i += 1) seen.push((await ask('198.51.100.20')).answer.count.is);
    expect(seen).toEqual(['ok', 'ok', 'ok', 'refused', 'refused']);
    expect((await ask('198.51.100.21')).answer.count.is).toBe('ok');
  });

  it('T-863 AC 7: without a signed address there is no count and no job, and the fact is saved', async () => {
    const { app, search } = await startRig(w.data);
    const b = new Browser(app, null);
    const res = await b.set(COUNTABLE);
    expect(res.answer.count).toEqual({ is: 'refused', by: 'unavailable' });
    expect(res.answer.jobs).toEqual({ is: 'refused', by: 'unavailable' });
    expect(search.counted).toEqual([]);
    expect((await b.get()).answer.state.facts.titles?.value).toEqual([TITLE]);
  });

  it('answers "unavailable" and charges nothing while there is no search, and when it fails', async () => {
    const without = new Browser((await startRig(w.data, { search: null })).app);
    expect((await without.set(COUNTABLE)).answer.count).toEqual({
      is: 'refused',
      by: 'unavailable',
    });
    const { app, search } = await startRig(w.data);
    search.fail = true;
    const res = await new Browser(app).set(COUNTABLE);
    expect(res).toMatchObject({ status: 200 });
    expect(res.answer.count).toEqual({ is: 'refused', by: 'unavailable' });
  });

  it('T-863 AC 3: the page answers by rules only, with a count, when no model reads the visitor', async () => {
    const res = await new Browser((await startRig(w.data)).app).set(COUNTABLE);
    expect(res).toMatchObject({ status: 200, answer: { rulesOnly: true, count: { is: 'ok' } } });
  });

  it('an address that used up its requests is told to wait, and can still clear everything', async () => {
    const { app } = await startRig(w.data);
    const b = new Browser(app);
    await b.set({ level: 'mid' });
    const all = await Promise.all(Array.from({ length: 241 }, () => new Browser(app).get()));
    expect(all.filter((r) => r.status === 429)).toHaveLength(1);
    expect((await b.get()).status).toBe(429);
    expect((await b.clear()).status).toBe(200);
    expect(await w.rows()).toEqual([]);
  });

  it('is 503 without the shared store: there is no visitor to serve', async () => {
    const { app, broken } = await startRig(w.data);
    broken.set('get', /^guest:/);
    const b = new Browser(app);
    b.token = 'A'.repeat(43);
    expect(await b.get()).toMatchObject({ status: 503, cookie: null });
  });
});
