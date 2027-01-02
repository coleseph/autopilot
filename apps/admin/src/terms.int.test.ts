/**
 * The /terms console through the admin app against real Postgres (T-953 part 2c, docs/design/T-953.md
 * D4): who may confirm, the key touch bound to one action, the actor taken only from the session, and
 * the watcher's tasks shown to an operator. The WebAuthn library is faked, as in the break-glass tests.
 */
import { entryContentHash, TERMS_REGISTER } from '@autopilot/core';
import {
  createTestDatabase,
  seedStaffForTest,
  staffAuditsForTest,
  type TestDatabase,
} from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createConsoleRig } from './__tests__/console-rig.js';

const URL_ = 'https://my.greenhouse.io/users/agreement';
const hashOf = (system: string) =>
  entryContentHash(TERMS_REGISTER.find((e) => e.system === system) ?? (undefined as never));
const SAY = { capacity: 'owner', evidence: 'Read the page on 2026-12-26 and agree.' };

describe.skipIf(process.env['DATABASE_URL'] === undefined)('terms console (T-953 2c)', () => {
  let rig: Awaited<ReturnType<typeof createConsoleRig<Who, TestDatabase['pool']>>>;
  let db: TestDatabase;
  let ids: Record<Who, string>;
  type Who = 'alice' | 'bob' | 'lawyer';
  type Rig = typeof rig;
  const call: Rig['call'] = (...a) => rig.call(...a);
  const csrfOf: Rig['csrfOf'] = (who) => rig.csrfOf(who);
  const stepUp: Rig['stepUp'] = (...a) => rig.stepUp(...a);
  const audit: Rig['audit'] = (action) => rig.audit(action);
  const confirmed = async () =>
    (
      await db.pool.query<{ confirmed_by: string; withdrawn_at: Date | null; id: string }>(
        'SELECT confirmed_by, withdrawn_at, id FROM submission_terms_confirmations',
      )
    ).rows;
  const greenhouse = {
    system: 'greenhouse',
    employer: null,
    ...SAY,
    entryHash: hashOf('greenhouse'),
  };

  beforeAll(async () => {
    db = await createTestDatabase();
    rig = await createConsoleRig(
      db,
      { seedStaffForTest, staffAuditsForTest },
      {
        alice: 'support',
        bob: 'admin',
        lawyer: 'support',
      },
    );
    ({ ids } = rig);
  });
  afterAll(async () => {
    await rig.close();
  });

  it('T-953 AC 4: a changed terms page shows on /terms as an open task with the sentences that changed', async () => {
    await db.pool.query(
      `INSERT INTO terms_page_snapshots (url, http_status, text_hash, normalised_text, fetched_at) VALUES
       ($1, 200, $2, 'you may use the service. automated access is allowed.', now()),
       ($1, 200, $3, 'you may use the service. automated access is not allowed.', now())`,
      [URL_, 'a'.repeat(64), 'b'.repeat(64)],
    );
    await db.pool.query(
      `INSERT INTO terms_review_tasks (url, kind, entries, old_hash, new_hash, opened_at)
       VALUES ($1, 'changed', ARRAY['greenhouse'], $2, $3, now())`,
      [URL_, 'a'.repeat(64), 'b'.repeat(64)],
    );
    const page = await call('bob', 'GET', '/terms');
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('Open tasks (1)');
    expect(page.body).toContain(URL_);
    expect(page.body).toContain('automated access is not allowed.');
    // Nothing moved by itself: greenhouse is still one click and nothing is confirmed.
    expect(page.body).toContain('<b>one_click</b>');
    expect(await confirmed()).toEqual([]);
  });

  it('a support agent without the grant is refused the page and every action', async () => {
    const csrf = await csrfOf('alice');
    expect((await call('alice', 'GET', '/terms')).statusCode).toBe(403);
    expect(
      (
        await call('alice', 'POST', '/terms/withdraw', {
          form: { _csrf: csrf, id: ids.bob },
        })
      ).statusCode,
    ).toBe(403);
    for (const path of ['/terms/confirm/options', '/terms/confirm/verify']) {
      expect((await call('alice', 'POST', path, { json: greenhouse, csrf })).statusCode).toBe(403);
    }
    expect(await confirmed()).toEqual([]);
  });

  it('only an admin gives the grant, with a key touch tied to that person and that direction', async () => {
    const give = { target: ids['lawyer'], on: true };
    expect((await stepUp('alice', '/terms/grant', give)).statusCode).toBe(403);
    // A touch collected for one person cannot give the grant to another.
    expect(
      (await stepUp('bob', '/terms/grant', give, { target: ids['alice'], on: true })).statusCode,
    ).toBe(400);
    expect((await audit('terms.grant')).length).toBe(0);
    expect((await stepUp('bob', '/terms/grant', give)).statusCode).toBe(200);
    const rows = await audit('terms.grant');
    expect(rows.map((r) => r.staff_user_id)).toEqual([ids['bob']]);
    expect((await call('lawyer', 'GET', '/terms')).statusCode).toBe(200);
    expect((await call('alice', 'GET', '/terms')).statusCode).toBe(403);
  });

  it('T-953 AC 2: a confirmation takes its hash from the deployed register and its person from the session, never from the body', async () => {
    // A hash the register does not hold (the page is out of date) confirms nothing.
    expect(
      (await stepUp('lawyer', '/terms/confirm', { ...greenhouse, entryHash: 'f'.repeat(64) }))
        .statusCode,
    ).toBe(409);
    expect(await confirmed()).toEqual([]);
    // The body names another staff member as the actor; it is dropped.
    const res = await stepUp('lawyer', '/terms/confirm', {
      ...greenhouse,
      actorId: ids['bob'],
      confirmedBy: ids['bob'],
      staffId: ids['bob'],
    });
    expect(res.statusCode).toBe(200);
    const rows = await confirmed();
    expect(rows.map((r) => r.confirmed_by)).toEqual([ids['lawyer']]);
    expect((await audit('terms.confirm')).map((r) => r.staff_user_id)).toEqual([ids['lawyer']]);
    const page = (await call('bob', 'GET', '/terms')).body;
    expect(page).toContain('<b>auto_allowed</b>');
    expect(page).toContain('lawyer@corp.test');
  });

  it('a key touch for one entry cannot confirm another, and the same entry cannot be confirmed twice', async () => {
    const lever = { system: 'lever', employer: null, ...SAY, entryHash: hashOf('lever') };
    expect((await stepUp('lawyer', '/terms/confirm', greenhouse, lever)).statusCode).toBe(400);
    expect((await stepUp('lawyer', '/terms/confirm', greenhouse)).statusCode).toBe(409);
    expect((await confirmed()).length).toBe(1);
  });

  it('a request with no session, or no csrf token, is refused', async () => {
    const csrf = await csrfOf('lawyer');
    const none = await call('nobody', 'POST', '/terms/confirm/options', { json: greenhouse });
    expect(none.statusCode).toBe(401);
    expect(
      (await call('lawyer', 'POST', '/terms/confirm/options', { json: greenhouse })).statusCode,
    ).toBe(401);
    expect(
      (await call('lawyer', 'POST', '/terms/withdraw', { form: { id: ids.bob } })).statusCode,
    ).toBe(400);
    expect(csrf).not.toBe('');
  });

  it('withdrawing a confirmation puts the site back to one click, audited', async () => {
    const csrf = await csrfOf('lawyer');
    const row = (await confirmed())[0];
    const res = await call('lawyer', 'POST', '/terms/withdraw', {
      form: { _csrf: csrf, id: row?.id ?? '' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('<b>one_click</b>');
    expect((await audit('terms.withdraw')).map((r) => r.staff_user_id)).toEqual([ids['lawyer']]);
    expect((await confirmed())[0]?.withdrawn_at).not.toBeNull();
  });

  it('T-953 AC 4: closing a task takes a written note, is audited, and changes nothing in the register', async () => {
    const task = await db.pool.query<{ id: string }>('SELECT id FROM terms_review_tasks');
    const csrf = await csrfOf('bob');
    const close = (note: string) =>
      call('bob', 'POST', '/terms/tasks/close', {
        form: { _csrf: csrf, id: task.rows[0]?.id ?? '', note },
      });
    expect((await close('too short')).statusCode).toBe(400);
    const res = await close(
      'Read the change: automated access is now barred, entry stays one click.',
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Open tasks (0)');
    expect((await audit('terms.close')).map((r) => r.staff_user_id)).toEqual([ids['bob']]);
    expect((await close('Read the change twice by mistake.')).statusCode).toBe(404);
    expect((await confirmed()).filter((r) => r.withdrawn_at === null)).toEqual([]);
  });
  it('T-754 AC 6: the page shows every fill switch at nobody and offers no way to change one', async () => {
    const page = (await call('bob', 'GET', '/terms')).body;
    for (const system of [
      'smartrecruiters',
      'workable',
      'paylocity',
      'workday',
      'taleo',
      'oracle_recruiting',
      'icims',
    ]) {
      expect(page).toContain(`<td>${system}</td>`);
    }
    expect(page.match(/<td><b>nobody<\/b><\/td>/gu)?.length).toBe(7);
    expect(page).not.toMatch(/<td><b>(owner|everyone)<\/b><\/td>/u);
    expect(page).toContain('No entry yet.');
    // No route of the console moves a switch, whatever it is called.
    const csrf = await csrfOf('bob');
    for (const path of ['/terms/fill/switch', '/terms/fill/open', '/fill/switch', '/terms/fill']) {
      const res = await call('bob', 'POST', path, {
        json: { system: 'workable', audience: 'everyone' },
        csrf,
      });
      expect(res.statusCode).toBe(404);
    }
    const rows = await db.pool.query<{ audience: string }>('SELECT audience FROM fill_switches');
    expect(rows.rows.map((r) => r.audience)).toEqual(Array.from({ length: 7 }, () => 'nobody'));
  });

  it('T-754 AC 6: a fill confirmation is refused for a system with no entry, for a send system, and for a person without the grant', async () => {
    const before = (await confirmed()).length;
    const fill = { system: 'workable', ...SAY, entryHash: 'a'.repeat(64) };
    // The fill register is empty until a system's terms are read: nothing can be confirmed.
    expect((await stepUp('lawyer', '/terms/fill/confirm', fill)).statusCode).toBe(400);
    // A system that is sent automatically is not a fill system.
    expect(
      (await stepUp('lawyer', '/terms/fill/confirm', { ...fill, system: 'greenhouse' })).statusCode,
    ).toBe(400);
    // A send entry's hash confirms nothing about filling.
    expect(
      (await stepUp('lawyer', '/terms/fill/confirm', { ...fill, entryHash: hashOf('greenhouse') }))
        .statusCode,
    ).toBe(400);
    expect((await stepUp('alice', '/terms/fill/confirm', fill)).statusCode).toBe(403);
    expect((await confirmed()).length).toBe(before);
    const subjects = await db.pool.query<{ subject: string }>(
      'SELECT DISTINCT subject FROM submission_terms_confirmations',
    );
    expect(subjects.rows.every((r) => r.subject === 'send')).toBe(true);
  });
});
