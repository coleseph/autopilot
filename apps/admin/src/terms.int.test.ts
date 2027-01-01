/**
 * The /terms console through the admin app against real Postgres (T-953 part 2c, docs/design/T-953.md
 * D4): who may confirm, the key touch bound to one action, the actor taken only from the session, and
 * the watcher's tasks shown to an operator. The WebAuthn library is faked, as in the break-glass tests.
 */
import { randomBytes } from 'node:crypto';
import { entryContentHash, TERMS_REGISTER } from '@autopilot/core';
import { connectSupport, type SupportConnection } from '@autopilot/db/support';
import { createTestDatabase, type TestDatabase } from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAdminApp } from './app.js';
import type { SsoIdentity, StaffSso } from './sso.js';
import { createWebAuthn } from './webauthn.js';

const AAGUID = '11111111-2222-4333-8444-555555555555';
const URL_ = 'https://my.greenhouse.io/users/agreement';
const hashOf = (system: string) =>
  entryContentHash(TERMS_REGISTER.find((e) => e.system === system) ?? (undefined as never));
const SAY = { capacity: 'owner', evidence: 'Read the page on 2026-12-26 and agree.' };

describe.skipIf(process.env['DATABASE_URL'] === undefined)('terms console (T-953 2c)', () => {
  let db: TestDatabase;
  let conn: SupportConnection;
  let app: Awaited<ReturnType<typeof buildAdminApp>>;
  let counter = 10;
  const ids: Record<string, string> = {};
  type Who = 'alice' | 'bob' | 'lawyer';
  const jars = new Map<Who, Map<string, string>>();
  const identities = new Map<string, SsoIdentity>();
  const sso: StaffSso = {
    authorizationUrl: (state) => `https://idp.test/authorize?state=${state}`,
    exchange: (code) => {
      const id = identities.get(code);
      return id ? Promise.resolve(id) : Promise.reject(new Error('bad code'));
    },
  };
  const lib = {
    generateRegistrationOptions: () => Promise.reject(new Error('unused')),
    verifyRegistrationResponse: () => Promise.reject(new Error('unused')),
    generateAuthenticationOptions: () =>
      Promise.resolve({ challenge: `auth-${randomBytes(6).toString('hex')}` }),
    verifyAuthenticationResponse: () => {
      counter += 1;
      return Promise.resolve({
        verified: true,
        authenticationInfo: { newCounter: counter, userVerified: true },
      });
    },
  };
  const webauthn = createWebAuthn({
    rpId: 'admin.corp.test',
    rpName: 'x',
    origin: 'https://admin.corp.test',
    allowedAaguids: [AAGUID],
    lib: lib as never,
  });

  const call = async (
    who: Who,
    method: 'GET' | 'POST',
    url: string,
    opts: { json?: unknown; form?: Record<string, string>; csrf?: string } = {},
  ) => {
    const jar = jars.get(who) ?? new Map<string, string>();
    jars.set(who, jar);
    const res = await app.inject({
      method,
      url,
      headers: {
        cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
        ...(opts.csrf ? { 'x-csrf-token': opts.csrf } : {}),
        ...(opts.form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
      },
      ...(opts.json !== undefined ? { payload: opts.json as object } : {}),
      ...(opts.form ? { payload: new URLSearchParams(opts.form).toString() } : {}),
    });
    const raw = res.headers['set-cookie'];
    for (const c of Array.isArray(raw) ? raw : raw ? [raw] : []) {
      const [pair = ''] = c.split(';');
      const i = pair.indexOf('=');
      if (pair.slice(i + 1) === '') jar.delete(pair.slice(0, i));
      else jar.set(pair.slice(0, i), pair.slice(i + 1));
    }
    return res;
  };
  const csrfOf = async (who: Who) =>
    /name="_csrf" value="([^"]+)"/.exec((await call(who, 'GET', '/')).body)?.[1] ?? '';
  const signIn = async (who: Who) => {
    jars.set(who, new Map());
    const login = await call(who, 'GET', '/auth/login');
    const state = new URL(String(login.headers['location'])).searchParams.get('state') ?? '';
    await call(who, 'GET', `/auth/callback?code=${who}&state=${state}`);
    const csrf =
      /name="csrf" content="([^"]+)"/.exec((await call(who, 'GET', '/mfa')).body)?.[1] ?? '';
    await call(who, 'POST', '/mfa/assert/options', { csrf });
    const res = await call(who, 'POST', '/mfa/assert/verify', {
      json: { response: { id: `cred-${who}` } },
      csrf,
    });
    expect(res.statusCode).toBe(200);
  };
  /** The two-step key touch: options, then verify with the same action in the body. */
  const stepUp = async (who: Who, prefix: string, body: object, verifyBody: object = body) => {
    const csrf = await csrfOf(who);
    const opts = await call(who, 'POST', `${prefix}/options`, { json: body, csrf });
    if (opts.statusCode !== 200) return opts;
    return call(who, 'POST', `${prefix}/verify`, {
      json: { ...verifyBody, response: { id: `cred-${who}` } },
      csrf,
    });
  };
  const audit = async (action: string) =>
    (
      await db.pool.query<{ detail: string | null; staff_user_id: string }>(
        'SELECT detail, staff_user_id FROM staff_audit_events WHERE action = $1 ORDER BY created_at, id',
        [action],
      )
    ).rows;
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
    conn = connectSupport(new URL(`/${db.name}`, process.env['DATABASE_URL']).href, 4);
    for (const [who, role] of [
      ['alice', 'support'],
      ['bob', 'admin'],
      ['lawyer', 'support'],
    ] as const) {
      const row = await db.pool.query<{ id: string }>(
        'INSERT INTO staff_users (auth_subject, email, role) VALUES ($1,$2,$3) RETURNING id',
        [`sub-${who}`, `${who}@corp.test`, role],
      );
      ids[who] = row.rows[0]?.id ?? '';
      await db.pool.query(
        "INSERT INTO staff_security_keys (staff_user_id, credential_id, public_key, aaguid, transports) VALUES ($1,$2,'AQID',$3,ARRAY['usb'])",
        [ids[who], `cred-${who}`, AAGUID],
      );
      identities.set(who, {
        authSubject: `sub-${who}`,
        email: `${who}@corp.test`,
        emailVerified: true,
        organizationId: 'org_staff',
        authMethod: 'SSO',
      });
    }
    app = await buildAdminApp({
      db: conn.db,
      sso,
      ssoPolicy: { staffOrganizationId: 'org_staff', emailDomain: 'corp.test' },
      webauthn,
      providerSessions: { revokeAll: () => Promise.resolve(0) },
      sessionSecret: randomBytes(32).toString('base64'),
    });
    for (const who of ['alice', 'bob', 'lawyer'] as const) await signIn(who);
  });
  afterAll(async () => {
    await app.close();
    await conn.close();
    await db.drop();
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
          form: { _csrf: csrf, id: ids['bob'] ?? '' },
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
    const none = await app.inject({
      method: 'POST',
      url: '/terms/confirm/options',
      payload: greenhouse,
    });
    expect(none.statusCode).toBe(401);
    expect(
      (await call('lawyer', 'POST', '/terms/confirm/options', { json: greenhouse })).statusCode,
    ).toBe(401);
    expect(
      (await call('lawyer', 'POST', '/terms/withdraw', { form: { id: ids['bob'] ?? '' } }))
        .statusCode,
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
