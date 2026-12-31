/**
 * Tests only: the console against real Postgres with people already signed in through a faked identity
 * provider and a faked security key (T-953 2c, T-968 4b).
 */
import { randomBytes } from 'node:crypto';
import { connectSupport } from '@autopilot/db/support';
import { expect } from 'vitest';
import { buildAdminApp } from './app.js';
import type { SsoIdentity, StaffSso } from './sso.js';
import { createWebAuthn } from './webauthn.js';

/** What this needs of the test database; the caller makes it, so only tests import the test helper. */
interface ConsoleDb {
  readonly name: string;
  readonly pool: {
    query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  };
  drop(): Promise<void>;
}

const AAGUID = '11111111-2222-4333-8444-555555555555';

function fakeKeys() {
  let counter = 10;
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
  return createWebAuthn({
    rpId: 'admin.corp.test',
    rpName: 'x',
    origin: 'https://admin.corp.test',
    allowedAaguids: [AAGUID],
    lib: lib as never,
  });
}

function fakeSso(who: readonly string[]): StaffSso {
  return {
    authorizationUrl: (state) => `https://idp.test/authorize?state=${state}`,
    exchange: (code) => {
      const id: SsoIdentity = {
        authSubject: `sub-${code}`,
        email: `${code}@corp.test`,
        emailVerified: true,
        organizationId: 'org_staff',
        authMethod: 'SSO',
      };
      return who.includes(code) ? Promise.resolve(id) : Promise.reject(new Error('bad code'));
    },
  };
}

async function seedStaff(db: ConsoleDb, who: string, role: string): Promise<string> {
  const row = await db.pool.query(
    'INSERT INTO staff_users (auth_subject, email, role) VALUES ($1,$2,$3) RETURNING id',
    [`sub-${who}`, `${who}@corp.test`, role],
  );
  const id = String(row.rows[0]?.['id']);
  await db.pool.query(
    "INSERT INTO staff_security_keys (staff_user_id, credential_id, public_key, aaguid, transports) VALUES ($1,$2,'AQID',$3,ARRAY['usb'])",
    [id, `cred-${who}`, AAGUID],
  );
  return id;
}

interface CallOptions {
  json?: unknown;
  form?: Record<string, string>;
  csrf?: string;
}

function browserOf(app: Awaited<ReturnType<typeof buildAdminApp>>) {
  const jars = new Map<string, Map<string, string>>();
  let address = 1;
  const call = async (who: string, method: 'GET' | 'POST', url: string, opts: CallOptions = {}) => {
    const jar = jars.get(who) ?? new Map<string, string>();
    jars.set(who, jar);
    const res = await app.inject({
      method,
      url,
      remoteAddress: `10.0.0.${address}`,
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
  const csrfOf = async (who: string) =>
    /name="_csrf" value="([^"]+)"/.exec((await call(who, 'GET', '/')).body)?.[1] ?? '';
  const signIn = async (who: string) => {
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
  const stepUp = async (who: string, prefix: string, body: object, verifyBody: object = body) => {
    const csrf = await csrfOf(who);
    const opts = await call(who, 'POST', `${prefix}/options`, { json: body, csrf });
    if (opts.statusCode !== 200) return opts;
    return call(who, 'POST', `${prefix}/verify`, {
      json: { ...verifyBody, response: { id: `cred-${who}` } },
      csrf,
    });
  };
  const newAddress = () => {
    address += 1;
  };
  return { call, csrfOf, signIn, stepUp, newAddress };
}

/** `people` maps a name to its console role; everyone holds a key and is signed in. */
export async function createConsoleRig<W extends string, D extends ConsoleDb>(
  db: D,
  people: Readonly<Record<W, 'support' | 'admin'>>,
) {
  const conn = connectSupport(new URL(`/${db.name}`, process.env['DATABASE_URL']).href, 4);
  const names = Object.keys(people) as W[];
  const ids = {} as Record<W, string>;
  for (const who of names) ids[who] = await seedStaff(db, who, people[who]);
  const app = await buildAdminApp({
    db: conn.db,
    sso: fakeSso(names),
    ssoPolicy: { staffOrganizationId: 'org_staff', emailDomain: 'corp.test' },
    webauthn: fakeKeys(),
    providerSessions: { revokeAll: () => Promise.resolve(0) },
    sessionSecret: randomBytes(32).toString('base64'),
  });
  const browser = browserOf(app);
  for (const who of names) await browser.signIn(who);
  const audit = async (action: string) =>
    (
      await db.pool.query(
        'SELECT detail, staff_user_id, trace_id FROM staff_audit_events WHERE action = $1 ORDER BY created_at, id',
        [action],
      )
    ).rows as { detail: string | null; staff_user_id: string; trace_id: string }[];
  const close = async () => {
    await app.close();
    await conn.close();
    await db.drop();
  };
  return { db, ids, audit, close, ...browser };
}
