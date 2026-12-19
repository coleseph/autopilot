/**
 * Signing a staff member out of every session (T-512 follow-up): each session cookie holds the member's
 * `session_epoch`, and raising it ends all cookies issued before. Real Postgres, fake SSO and key library.
 */
import { randomBytes } from 'node:crypto';
import { connectSupport, type SupportConnection } from '@autopilot/db/support';
import { createTestDatabase, type TestDatabase } from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAdminApp } from './app.js';
import type { SsoIdentity, StaffSso } from './sso.js';
import { createWebAuthn } from './webauthn.js';

const AAGUID = '11111111-2222-4333-8444-555555555555';
type Who = 'alice' | 'bob' | 'carol';

describe.skipIf(process.env['DATABASE_URL'] === undefined)('staff sign out everywhere', () => {
  let db: TestDatabase;
  let conn: SupportConnection;
  let app: Awaited<ReturnType<typeof buildAdminApp>>;
  let counter = 10;
  let cloned = false;
  const ids: Record<string, string> = {};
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
      Promise.resolve({ challenge: `a-${randomBytes(6).toString('hex')}` }),
    verifyAuthenticationResponse: () => {
      if (!cloned) counter += 1;
      return Promise.resolve({
        verified: true,
        authenticationInfo: { newCounter: counter, userVerified: true },
      });
    },
  };

  /** Each browser holds its own cookie jar, so one member can be signed in twice. */
  const jars = new Map<string, Map<string, string>>();
  const call = async (
    jar: string,
    method: 'GET' | 'POST',
    url: string,
    opts: { json?: unknown; form?: Record<string, string>; csrf?: string } = {},
  ) => {
    const cookies = jars.get(jar) ?? new Map<string, string>();
    jars.set(jar, cookies);
    const res = await app.inject({
      method,
      url,
      remoteAddress: `10.0.0.${[...jars.keys()].indexOf(jar) + 1}`, // a rate-limit bucket per browser
      headers: {
        cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; '),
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
      if (pair.slice(i + 1) === '') cookies.delete(pair.slice(0, i));
      else cookies.set(pair.slice(0, i), pair.slice(i + 1));
    }
    return res;
  };
  const csrfOf = async (jar: string, path: string) =>
    /name="(?:_)?csrf(?:_token)?"[^>]*value="([^"]+)"|name="csrf" content="([^"]+)"/u
      .exec((await call(jar, 'GET', path)).body)
      ?.slice(1)
      .find(Boolean) ?? '';
  /** A browser signs in as `who` (SSO, then the key). */
  const signIn = async (jar: string, who: Who) => {
    jars.set(jar, new Map());
    const login = await call(jar, 'GET', '/auth/login');
    const state = new URL(String(login.headers['location'])).searchParams.get('state') ?? '';
    await call(jar, 'GET', `/auth/callback?code=${who}&state=${state}`);
    const csrf = await csrfOf(jar, '/mfa');
    await call(jar, 'POST', '/mfa/assert/options', { csrf });
    const res = await call(jar, 'POST', '/mfa/assert/verify', {
      json: { response: { id: `cred-${who}` } },
      csrf,
    });
    expect(res.statusCode).toBe(200);
  };
  const home = async (jar: string) => (await call(jar, 'GET', '/')).statusCode;
  const audit = async (action: string) =>
    (
      await db.pool.query<{ detail: string | null; staff_user_id: string }>(
        'SELECT detail, staff_user_id FROM staff_audit_events WHERE action = $1 ORDER BY created_at, id',
        [action],
      )
    ).rows;
  const epochOf = async (who: Who) =>
    (
      await db.pool.query<{ session_epoch: number }>(
        'SELECT session_epoch FROM staff_users WHERE id = $1',
        [ids[who]],
      )
    ).rows[0]?.session_epoch;

  beforeAll(async () => {
    db = await createTestDatabase();
    conn = connectSupport(new URL(`/${db.name}`, process.env['DATABASE_URL']).href, 4);
    for (const [who, role] of [
      ['alice', 'support'],
      ['bob', 'admin'],
      ['carol', 'admin'],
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
      webauthn: createWebAuthn({
        rpId: 'admin.corp.test',
        rpName: 'x',
        origin: 'https://admin.corp.test',
        allowedAaguids: [AAGUID],
        lib: lib as never,
      }),
      providerSessions: { revokeAll: () => Promise.resolve(0) },
      sessionSecret: randomBytes(32).toString('base64'),
    });
  });
  afterAll(async () => {
    await app.close();
    await conn.close();
    await db.drop();
  });

  it('ends every session of the member who signs out, and nobody else’s', async () => {
    await signIn('alice-laptop', 'alice');
    await signIn('alice-phone', 'alice');
    await signIn('bob-laptop', 'bob');
    expect(await home('alice-laptop')).toBe(200);
    const out = await call('alice-laptop', 'POST', '/signout-all', {
      form: { _csrf: await homeCsrf('alice-laptop') },
    });
    expect(out.statusCode).toBe(303);
    expect(await home('alice-laptop')).toBe(303);
    expect(await home('alice-phone')).toBe(303);
    expect(await home('bob-laptop')).toBe(200);
    expect(await epochOf('alice')).toBe(1);
    expect((await audit('staff.session.revoke_all')).at(-1)).toMatchObject({
      staff_user_id: ids['alice'],
      detail: `target=${ids['alice']} epoch=1`,
    });
    // Signing in again works and carries the new epoch.
    await signIn('alice-laptop', 'alice');
    expect(await home('alice-laptop')).toBe(200);
  });

  async function homeCsrf(jar: string): Promise<string> {
    const body = (await call(jar, 'GET', '/')).body;
    return (
      /action="\/signout-all">\s*<input type="hidden" name="_csrf" value="([^"]+)"/u.exec(
        body,
      )?.[1] ?? ''
    );
  }

  it('lets an admin end another member’s sessions, and refuses support staff doing so', async () => {
    await signIn('alice-laptop', 'alice');
    await signIn('carol-laptop', 'carol');
    await signIn('bob-laptop', 'bob');
    const aliceCsrf = await homeCsrf('alice-laptop');
    const refused = await call('alice-laptop', 'POST', `/staff/${ids['carol']}/signout-all`, {
      form: { _csrf: aliceCsrf },
    });
    expect(refused.statusCode).toBe(403);
    expect(await home('carol-laptop')).toBe(200);
    const bobCsrf = await homeCsrf('bob-laptop');
    const done = await call('bob-laptop', 'POST', `/staff/${ids['carol']}/signout-all`, {
      form: { _csrf: bobCsrf },
    });
    expect(done.statusCode).toBe(303);
    expect(await home('carol-laptop')).toBe(303);
    expect(await home('bob-laptop')).toBe(200);
    expect((await audit('staff.session.revoke_all')).at(-1)?.detail).toContain(
      `target=${ids['carol']}`,
    );
  });

  it('refuses a request without the csrf token', async () => {
    await signIn('bob-laptop', 'bob');
    const before = await epochOf('bob');
    const res = await call('bob-laptop', 'POST', '/signout-all', { form: {} });
    expect(res.statusCode).toBe(400);
    expect(await epochOf('bob')).toBe(before);
  });

  it('ends the other sessions of a member whose key is retired as possibly cloned', async () => {
    await signIn('carol-laptop', 'carol');
    await signIn('carol-phone', 'carol');
    expect(await home('carol-phone')).toBe(200);
    const before = await epochOf('carol');
    // A third browser asserts with a counter that did not advance.
    cloned = true;
    jars.set('carol-clone', new Map());
    const login = await call('carol-clone', 'GET', '/auth/login');
    const state = new URL(String(login.headers['location'])).searchParams.get('state') ?? '';
    await call('carol-clone', 'GET', `/auth/callback?code=carol&state=${state}`);
    const csrf = await csrfOf('carol-clone', '/mfa');
    await call('carol-clone', 'POST', '/mfa/assert/options', { csrf });
    const res = await call('carol-clone', 'POST', '/mfa/assert/verify', {
      json: { response: { id: 'cred-carol' } },
      csrf,
    });
    cloned = false;
    expect(res.statusCode).toBe(403);
    expect(await epochOf('carol')).toBe((before ?? 0) + 1);
    expect(await home('carol-laptop')).toBe(303);
    expect(await home('carol-phone')).toBe(303);
  });

  it('keeps the database rules: support staff only for themselves, unknown targets refused', async () => {
    const fn = (actor: string, target: string) =>
      db.pool.query('SELECT staff_sign_out_all($1::uuid, $2::uuid)', [ids[actor], ids[target]]);
    await expect(fn('alice', 'bob')).rejects.toThrow(/admin with a security key/u);
    await expect(fn('alice', 'alice')).resolves.toBeDefined();
    await expect(
      db.pool.query('SELECT staff_sign_out_all($1::uuid, $2::uuid)', [
        ids['bob'],
        '6a1a6f0e-1b0e-4a6e-9a3e-0c6f2f1b7aff',
      ]),
    ).rejects.toThrow(/unknown staff member/u);
  });
});
