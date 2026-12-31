/**
 * T-991 AC 5: the invite page through the admin app against real Postgres: only the one configured
 * staff account makes or cancels codes, each behind a key touch.
 */
import { randomBytes } from 'node:crypto';
import {
  connectSupport,
  deriveInviteKey,
  inviteHash,
  type SupportConnection,
} from '@autopilot/db/support';
import { createTestDatabase, type TestDatabase } from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAdminApp } from './app.js';
import type { SsoIdentity, StaffSso } from './sso.js';
import { createWebAuthn } from './webauthn.js';

const AAGUID = '11111111-2222-4333-8444-555555555555';
const KEY = deriveInviteKey('k'.repeat(44));

describe.skipIf(process.env['DATABASE_URL'] === undefined)('invite page (T-991)', () => {
  let db: TestDatabase;
  let conn: SupportConnection;
  let app: Awaited<ReturnType<typeof buildAdminApp>>;
  let counter = 10;
  const ids: Record<string, string> = {};
  type Who = 'alice' | 'bob' | 'lawyer' | 'mallory';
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
  beforeAll(async () => {
    db = await createTestDatabase();
    conn = connectSupport(new URL(`/${db.name}`, process.env['DATABASE_URL']).href, 4);
    for (const [who, role] of [
      ['alice', 'support'],
      ['bob', 'admin'],
      ['lawyer', 'support'],
      ['mallory', 'support'],
    ] as const) {
      // An admin types a staff row's address, so it says nothing about who signs in: mallory's row
      // carries the named address, the identity provider's verified one is their own.
      const row = await db.pool.query<{ id: string }>(
        'INSERT INTO staff_users (auth_subject, email, role) VALUES ($1,$2,$3) RETURNING id',
        [`sub-${who}`, who === 'mallory' ? 'alice@corp.test' : `${who}@corp.test`, role],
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
      // Bob is an admin and alice support staff: only the named account counts, whatever its role.
      invites: { staffEmail: 'alice@corp.test', key: KEY },
    });
    for (const who of ['alice', 'bob', 'lawyer', 'mallory'] as const) await signIn(who);
  });
  afterAll(async () => {
    await app.close();
    await conn.close();
    await db.drop();
  });

  const rows = async () =>
    (
      await db.pool.query<{ id: string; code_hash: Buffer; cancelled_at: Date | null }>(
        'SELECT id, code_hash, cancelled_at FROM invites ORDER BY created_at, id',
      )
    ).rows;

  it('T-991 AC 5: the named account makes a code, sees it once and cancels it', async () => {
    const made = await stepUp('alice', '/invites/create', {});
    expect(made.statusCode).toBe(200);
    const { code } = made.json<{ code: string }>();
    const [row] = await rows();
    expect(row?.code_hash.equals(inviteHash(KEY, code))).toBe(true);
    const page = await call('alice', 'GET', '/invites');
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('unused until');
    expect(page.body).not.toContain(code);
    expect((await stepUp('alice', '/invites/cancel', { id: row?.id })).statusCode).toBe(200);
    expect((await rows())[0]?.cancelled_at).not.toBeNull();
    expect((await call('alice', 'GET', '/invites')).body).toContain('cancelled');
    expect((await call('alice', 'GET', '/')).body).toContain('href="/invites"');
  });

  it('T-991 AC 5: an admin or another support account is refused the page and both actions', async () => {
    const before = await rows();
    for (const who of ['bob', 'lawyer'] as const) {
      expect((await call(who, 'GET', '/invites')).statusCode).toBe(403);
      expect((await call(who, 'GET', '/')).body).not.toContain('href="/invites"');
      expect((await stepUp(who, '/invites/create', {})).statusCode).toBe(403);
      expect((await stepUp(who, '/invites/cancel', { id: before[0]?.id })).statusCode).toBe(403);
    }
    expect(await rows()).toEqual(before);
  });

  it('T-991 AC 5: a second staff row carrying the named address is refused', async () => {
    const before = await rows();
    expect((await call('mallory', 'GET', '/invites')).statusCode).toBe(403);
    expect((await call('mallory', 'GET', '/')).body).not.toContain('href="/invites"');
    expect((await stepUp('mallory', '/invites/create', {})).statusCode).toBe(403);
    expect(await rows()).toEqual(before);
  });

  it('T-991 AC 5: with no account named, or no session, nobody can', async () => {
    const unnamed = await buildAdminApp({
      db: conn.db,
      sso,
      ssoPolicy: { staffOrganizationId: 'org_staff', emailDomain: 'corp.test' },
      webauthn,
      providerSessions: { revokeAll: () => Promise.resolve(0) },
      sessionSecret: randomBytes(32).toString('base64'),
      invites: { key: KEY },
    });
    const named = app;
    app = unnamed;
    try {
      await signIn('alice');
      expect((await call('alice', 'GET', '/invites')).statusCode).toBe(403);
      expect((await stepUp('alice', '/invites/create', {})).statusCode).toBe(403);
    } finally {
      app = named;
      await unnamed.close();
      await signIn('alice');
    }
    for (const url of ['/invites/create/verify', '/invites/cancel/options'])
      expect((await app.inject({ method: 'POST', url, payload: {} })).statusCode).toBe(401);
  });

  it('T-991 AC 5: a touch for one action does not authorise another', async () => {
    const csrf = await csrfOf('alice');
    await call('alice', 'POST', '/invites/cancel/options', {
      json: { id: '00000000-0000-4000-8000-000000000000' },
      csrf,
    });
    const before = (await rows()).length;
    const res = await call('alice', 'POST', '/invites/create/verify', {
      json: { response: { id: 'cred-alice' } },
      csrf,
    });
    expect(res.statusCode).toBe(400);
    expect((await rows()).length).toBe(before);
  });
});
