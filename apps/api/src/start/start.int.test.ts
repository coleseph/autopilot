/**
 * T-863 part 3 against real Postgres: a visitor without an account saves facts, gets a count, and can
 * clear everything. The cookie is the only way in, and every limit refuses in plain words.
 */
import { randomUUID } from 'node:crypto';
import type { DataAccessHandle } from '@autopilot/db';
import { DATABASE_URL } from '@autopilot/db/testing';
import { createLogger } from '@autopilot/observability';
import { describe, expect, it } from 'vitest';
import { USER_A } from '../../test/helpers';
import { Browser, COUNTABLE, startRig, TITLE, useStartDatabase } from '../../test/start-rig';
import { apiLogger } from '../compose';

const DAY = 86_400;

describe.skipIf(DATABASE_URL === undefined)('T-863 the start page API (real Postgres)', () => {
  const w = useStartDatabase();
  const { q, rows, open } = w;

  it('is a 404 everywhere while the switch is off, missing or unreadable', async () => {
    const closed = async (d: DataAccessHandle) => {
      const b = new Browser((await startRig(d)).app);
      return [
        (await b.get()).status,
        (await b.set({ level: 'mid' })).status,
        (await b.clear()).status,
      ];
    };
    await open(false);
    expect(await closed(w.data)).toEqual([404, 404, 404]);
    await q("DELETE FROM feature_flags WHERE key = 'start_chat'");
    expect(await closed(w.data)).toEqual([404, 404, 404]);
    await open(true);
    const down = { ...w.data, withGlobalReadTx: () => Promise.reject(new Error('down')) };
    expect(await closed(down)).toEqual([404, 404, 404]);
    expect(await rows()).toEqual([]);
  });

  it('reading creates nothing; the first fact makes the row, the key and the cookie', async () => {
    const { app } = await startRig(w.data);
    const b = new Browser(app);
    const empty = await b.get();
    expect(empty).toMatchObject({ status: 200, cookie: null });
    expect(empty.answer).toEqual({
      state: { v: 1, facts: {}, asked: [], skipped: [], declined: [] },
      count: { is: 'not_counted' },
      jobs: { is: 'not_counted' },
      rulesOnly: true,
      choice: null,
      lines: [{ id: 'ask_titles', text: expect.stringContaining('What kind of work') as string }],
      next: null,
      panel: [],
      payCheck: null,
    });
    expect((await b.put({})).cookie).toBeNull();
    expect(await rows()).toEqual([]);

    const first = await b.set({ level: 'senior', needsSponsorship: true });
    expect(first.status, first.raw).toBe(200);
    expect(first.cookie).toMatch(
      /^__Host-ap_start=[\w-]{43}; Path=\/; Secure; SameSite=Lax; HttpOnly; Max-Age=86400$/,
    );
    expect(first.answer.state.facts).toEqual({
      level: { value: 'senior', origin: 'tapped', confirmed: true },
      needsSponsorship: { value: true, origin: 'tapped', confirmed: true },
    });
    expect((await b.get()).answer.state).toEqual(first.answer.state);
    const next = await b.put({ remove: ['level'], skip: ['clearance'], decline: ['add_remote'] });
    expect(next.answer.state).toMatchObject({ skipped: ['clearance'], declined: ['add_remote'] });
    expect(Object.keys(next.answer.state.facts)).toEqual(['needsSponsorship']);
    expect(await rows()).toHaveLength(1);
    const kept = await q<{ notice_version: number }>('SELECT notice_version FROM guest_starts');
    expect(kept).toEqual([{ notice_version: 1 }]);
  });

  it('refuses facts from a page that showed another notice', async () => {
    const b = new Browser((await startRig(w.data)).app);
    const res = await b.put({ noticeVersion: 2, set: { level: 'mid' } });
    expect(res.status).toBe(409);
    expect(res.raw).toContain('"code":"notice_outdated"');
    expect(await rows()).toEqual([]);
  });

  describe('the cookie (AC 8)', () => {
    it('T-863 AC 8: a value the server did not issue is nobody, and never comes back', async () => {
      const { app, kv } = await startRig(w.data);
      for (const made of ['A'.repeat(43), 'x', randomUUID(), 'A'.repeat(4000), '{"v":1}']) {
        const b = new Browser(app);
        b.token = made;
        expect((await b.get()).answer.state.facts).toEqual({});
        const res = await b.set({ level: 'mid' });
        expect(res.status).toBe(200);
        expect(b.token).not.toBe(made);
        expect(await kv.get(`guest:${made}`)).toBeNull();
      }
      expect(new Set(await rows()).size).toBe(5);
    });

    it('T-863 AC 8: a cookie planted in another browser opens nothing that is typed after it', async () => {
      const { app, clock } = await startRig(w.data);
      const attacker = new Browser(app);
      await attacker.set({ level: 'junior' });
      const victim = new Browser(app);
      victim.token = attacker.token;
      await victim.set({ usPerson: false });
      expect(victim.token).not.toBe(attacker.token);
      for (const after of [0, 61_000]) {
        clock.ms += after;
        for (const res of [await attacker.get(), await attacker.put({}), await attacker.clear()])
          expect(res.raw).not.toContain('usPerson');
      }
      expect((await victim.get()).answer.state.facts).toHaveProperty('usPerson');
    });

    it('a just replaced cookie gets 409 start_busy, never a new visitor; a minute later it is nobody', async () => {
      const { app, clock } = await startRig(w.data);
      const b = new Browser(app);
      await b.set({ level: 'mid' });
      const old = b.token;
      await b.set({ level: 'senior' });
      const late = new Browser(app);
      late.token = old;
      for (const res of [await late.get(), await late.set({ level: 'vp' }), await late.clear()]) {
        expect(res).toMatchObject({ status: 409, cookie: null });
        expect(res.raw).toContain('"code":"start_busy"');
      }
      expect(await rows()).toHaveLength(1);
      clock.ms += 61_000;
      expect((await late.get()).answer.state.facts).toEqual({});
      expect((await b.get()).answer.state.facts.level?.value).toBe('senior');
    });

    it('two writes at once: one is saved, the other is told to send it again, and no fact is lost', async () => {
      const { app } = await startRig(w.data);
      const b = new Browser(app);
      await b.set({ level: 'mid' });
      const tabs = [{ usPerson: true }, { clearance: 'held' }, { needsSponsorship: false }].map(
        (set) => ({ set, tab: Object.assign(new Browser(app), { token: b.token }) }),
      );
      const sent = await Promise.all(tabs.map(({ tab, set }) => tab.set(set)));
      expect(sent.map((r) => r.status).sort()).toEqual([200, 409, 409]);
      const won = tabs[sent.findIndex((r) => r.status === 200)]?.tab ?? b;
      expect(Object.keys((await won.get()).answer.state.facts)).toHaveLength(2);
      expect(await rows()).toHaveLength(1);
    });

    it('T-863 AC 8: a failure at any step of the first write leaves a working page and no live copy', async () => {
      const { app, broken, clock } = await startRig(w.data);
      const b = new Browser(app);
      broken.set('set', /^guest:/);
      expect(await b.set({ level: 'mid' })).toMatchObject({ status: 503, cookie: null });
      broken.set('set', /^guest-notice:/);
      expect(await b.set({ level: 'mid' })).toMatchObject({ status: 503, cookie: null });
      broken.clear();
      expect(await rows()).toEqual([]);
      const bad = { ...w.data, withGuestTx: () => Promise.reject(new Error('down')) };
      expect(await new Browser((await startRig(bad)).app).set({ level: 'mid' })).toMatchObject({
        status: 503,
        cookie: null,
      });

      // The store cannot mark the old token as replaced: it still opens nothing, because the key changed.
      await b.set({ level: 'mid' });
      const old = new Browser(app);
      old.token = b.token;
      broken.set('set', /replaced/);
      expect((await b.set({ level: 'vp' })).status).toBe(200);
      broken.clear();
      clock.ms += 61_000;
      expect(await old.get()).toMatchObject({ status: 409 });
      expect(await old.set({ level: 'junior' })).toMatchObject({ status: 409 });
      expect((await b.get()).answer.state.facts.level?.value).toBe('vp');
    });
  });

  describe('24 hours (AC 4)', () => {
    it('T-863 AC 4: every visit moves the key, the notice, the row and the cookie; 24 idle hours end them', async () => {
      const { app, clock, kv } = await startRig(w.data);
      const b = new Browser(app);
      await b.set({ level: 'mid' });
      const [id] = await rows();
      // The row moves at most every five minutes, and the cookie moves with it.
      expect((await b.get()).cookie).toBeNull();
      await q("UPDATE guest_starts SET last_seen_at = now() - interval '23 hours'");
      clock.ms += (DAY - 60) * 1000;
      const back = await b.get();
      expect(back.cookie).toContain(`${b.token ?? ''}; Path=/`);
      expect(back.cookie).toContain('Max-Age=86400');
      const seen = await q<{ fresh: boolean }>(
        "SELECT last_seen_at > now() - interval '1 minute' AS fresh FROM guest_starts",
      );
      expect(seen).toEqual([{ fresh: true }]);
      clock.ms += (DAY - 60) * 1000;
      expect((await b.get()).answer.state.facts.level?.value).toBe('mid');
      expect(await kv.get(`guest-notice:${id ?? ''}`)).not.toBeNull();
      clock.ms += DAY * 1000;
      expect((await b.get()).answer.state.facts).toEqual({});
      expect(await kv.get(`guest-notice:${id ?? ''}`)).toBeNull();
    });

    it('T-863 AC 4: "Clear everything" removes the key, the notice, the row and the cookie in the request', async () => {
      const { app, kv } = await startRig(w.data);
      const b = new Browser(app);
      await b.set({ level: 'mid' });
      const token = b.token ?? '';
      const [id = ''] = await rows();
      const before = await q("SELECT 1 FROM audit_events WHERE action = 'guest.cleared'");
      const res = await b.clear();
      expect(res).toMatchObject({ status: 200 });
      expect(res.cookie).toMatch(/^__Host-ap_start=; .*Max-Age=0$/);
      expect(await rows()).toEqual([]);
      expect([await kv.get(`guest:${token}`), await kv.get(`guest-notice:${id}`)]).toEqual([
        null,
        null,
      ]);
      const audit = await q("SELECT * FROM audit_events WHERE action = 'guest.cleared'");
      expect(audit).toHaveLength(before.length + 1);
      expect(JSON.stringify(audit)).not.toContain(id);
      // Somebody with nothing to clear writes no row.
      expect((await new Browser(app).clear()).status).toBe(200);
      expect(await q("SELECT 1 FROM audit_events WHERE action = 'guest.cleared'")).toHaveLength(
        audit.length,
      );
    });

    it('is cleared when the key is gone, also if the database is not there; a row with a file waits for the sweep', async () => {
      const { app, kv, broken } = await startRig(w.data);
      const b = new Browser(app);
      await b.set({ level: 'mid' });
      const token = b.token ?? '';
      broken.set('delete', /^guest:/);
      expect((await b.clear()).status).toBe(503); // not cleared, and it says so
      broken.clear();
      const down = await startRig({
        ...w.data,
        withGuestTx: () => Promise.reject(new Error('down')),
      });
      await down.kv.set(`guest:${token}`, (await kv.get(`guest:${token}`)) ?? '', DAY);
      const other = new Browser(down.app);
      other.token = token;
      expect((await other.clear()).status).toBe(200);
      expect(await down.kv.get(`guest:${token}`)).toBeNull();

      await q('UPDATE guest_starts SET resume_notice_version = 1, file_id = gen_random_uuid()');
      expect((await b.clear()).status).toBe(200);
      const due = await q<{ due: boolean }>(
        "SELECT last_seen_at < now() - interval '24 hours 5 minutes' AS due FROM guest_starts",
      );
      expect(due).toEqual([{ due: true }]);
    });
  });

  it('serves a signed-in person as a visitor: no user, no user transaction, no other cookie', async () => {
    let used = 0;
    const touched = () => {
      used += 1;
      return Promise.reject(new Error('a guest route used the account'));
    };
    const { app } = await startRig(w.data, {
      deps: {
        db: { withUserTx: touched, ping: () => Promise.resolve() },
        principals: { resolve: touched },
      },
    });
    const b = new Browser(app, '198.51.100.20', { 'x-test-user': USER_A });
    expect((await b.get()).status).toBe(200);
    expect((await b.set({ level: 'mid' })).status).toBe(200);
    expect((await b.clear()).status).toBe(200);
    expect(used).toBe(0);
  });

  it('T-863 AC 9: nothing a visitor sends reaches a log, a span, an audit row, the model ledger or a table', async () => {
    let log = '';
    const logger = apiLogger(
      createLogger({
        service: 'api',
        env: 'test',
        version: 'x',
        destination: { write: (s: string) => void (log += s) },
      }),
    );
    const MARK = 'zqmarkerveteran';
    w.tracer.reset();
    const { app, broken, search } = await startRig(w.data, { deps: { logger } });
    const b = new Browser(app);
    // In a value, a key and the text of a body that is not JSON.
    for (const body of [
      { set: { level: MARK } },
      { set: { [MARK]: 1 } },
      { [MARK]: MARK },
      { remove: [MARK] },
      { set: { titles: [MARK] } },
    ]) {
      const res = await b.put(body);
      expect(res.status).toBe(400);
      expect(res.raw).not.toContain(MARK);
    }
    const broke = await app.inject({
      method: 'PUT',
      url: '/v1/start/facts',
      headers: { 'content-type': 'application/json' },
      payload: `{"set": ${MARK}`,
    });
    expect(broke.statusCode).toBe(400);
    // In the cookie, and in errors from the parts below.
    b.token = MARK;
    await b.set(COUNTABLE);
    const { token } = b;
    const [id = ''] = await rows();
    search.fail = true;
    await b.put({});
    broken.set('get', /^guest:/);
    await b.get();
    broken.clear();
    const bad = {
      ...w.data,
      withGuestTx: () => Promise.reject(new Error(`Failed query: params: ${MARK} ${token}`)),
    };
    const worse = new Browser((await startRig(bad, { deps: { logger } })).app);
    expect((await worse.set({ level: 'mid' })).status).toBe(503);

    expect(log).toContain('start.step_failed');
    const spans = JSON.stringify(
      w.tracer.getFinishedSpans().map((s) => [s.name, s.attributes, s.events, s.status]),
    );
    const tables = JSON.stringify([
      await q('SELECT * FROM audit_events'),
      await q('SELECT * FROM llm_calls'),
      await q("SELECT id, encode(enc_state, 'escape') AS e FROM guest_starts"),
    ]);
    for (const secret of [MARK, token, TITLE]) {
      expect(log).not.toContain(secret);
      expect(spans).not.toContain(secret);
      expect(tables).not.toContain(secret);
    }
    expect(log + spans).not.toContain(id);
  });
});
