/**
 * The admin app end to end against real Postgres: SSO (faked), the hardware-key ceremony (library
 * faked, policy real), staff administration and the audit trail, all through the staff_* functions.
 */
import { createHash, randomBytes } from 'node:crypto';
import { connectSupport, type SupportConnection } from '@autopilot/db/support';
import {
  createTestDatabase,
  setSendRouteAgeForTest,
  type TestDatabase,
} from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAdminApp, enrolmentCodeHash } from './app.js';
import type { SsoIdentity, StaffSso } from './sso.js';
import { createWebAuthn } from './webauthn.js';
import { attestationWithChain } from './webauthn.fixture.js';

const AAGUID = '11111111-2222-4333-8444-555555555555';
const ORIGIN = 'https://admin.corp.test';

describe.skipIf(process.env['DATABASE_URL'] === undefined)('support console app (T-512)', () => {
  let ctx: TestDatabase;
  let conn: SupportConnection;
  let clock = 1_800_000_000_000;
  const identities = new Map<string, SsoIdentity>();
  const idp = (over: Partial<SsoIdentity> = {}): SsoIdentity => ({
    authSubject: 'sub-admin',
    email: 'admin@corp.test',
    emailVerified: true,
    organizationId: 'org_staff',
    authMethod: 'SSO',
    ...over,
  });
  const sso: StaffSso = {
    authorizationUrl: (state) => `https://idp.test/authorize?state=${state}`,
    exchange: (code) => {
      const id = identities.get(code);
      return id ? Promise.resolve(id) : Promise.reject(new Error('bad code'));
    },
  };
  // Scriptable stand-in for @simplewebauthn/server: the policy in webauthn.ts is the real one.
  let nextFmt = 'packed';
  let nextAaguid = AAGUID;
  let nextCounter = 1;
  let credN = 0;
  const lib = {
    generateRegistrationOptions: (o: { userName: string }) =>
      Promise.resolve({
        challenge: `reg-${randomBytes(6).toString('hex')}`,
        user: { id: 'dXNlcg', name: o.userName },
      }),
    verifyRegistrationResponse: () => {
      credN += 1;
      return Promise.resolve({
        verified: true,
        registrationInfo: {
          fmt: nextFmt,
          attestationObject: attestationWithChain(),
          aaguid: nextAaguid,
          userVerified: true,
          credential: {
            id: `cred-${String(credN)}`,
            publicKey: new Uint8Array([credN, 2, 3]),
            counter: 0,
            transports: ['usb'],
          },
        },
      });
    },
    generateAuthenticationOptions: () =>
      Promise.resolve({ challenge: `auth-${randomBytes(6).toString('hex')}` }),
    verifyAuthenticationResponse: () =>
      Promise.resolve({
        verified: true,
        authenticationInfo: { newCounter: nextCounter, userVerified: true },
      }),
  };

  let app: Awaited<ReturnType<typeof buildAdminApp>>;
  let adminId = '';
  const consumer = '6a1a6f0e-1b0e-4a6e-9a3e-0c6f2f1b7a01';
  const grantId = '6a1a6f0e-1b0e-4a6e-9a3e-0c6f2f1b7a02';
  const providerRevoked: string[] = [];
  let providerFails = false;
  let agentId = '';

  const cookies = new Map<string, string>();
  const jar = () => [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  const take = (res: { headers: Record<string, unknown> }) => {
    const raw = res.headers['set-cookie'];
    for (const c of Array.isArray(raw) ? raw : raw ? [raw] : []) {
      const [pair = ''] = String(c).split(';');
      const i = pair.indexOf('=');
      const v = pair.slice(i + 1);
      if (v === '') cookies.delete(pair.slice(0, i));
      else cookies.set(pair.slice(0, i), v);
    }
  };
  // The app limits each address to 120 requests a minute; this file sends more than that, so the caller's
  // address changes every 100 requests (the limit itself is tested below).
  let sent = 0;
  const call = async (
    method: 'GET' | 'POST',
    url: string,
    opts: { body?: unknown; csrf?: string; form?: Record<string, string> } = {},
  ) => {
    sent += 1;
    const res = await app.inject({
      method,
      url,
      remoteAddress: `10.0.0.${String(1 + Math.floor(sent / 100))}`,
      headers: {
        cookie: jar(),
        ...(opts.csrf ? { 'x-csrf-token': opts.csrf } : {}),
        ...(opts.form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
      },
      ...(opts.body !== undefined ? { payload: opts.body as object } : {}),
      ...(opts.form ? { payload: new URLSearchParams(opts.form).toString() } : {}),
    });
    take(res);
    return res;
  };
  const csrfFromMfa = async () =>
    /name="csrf" content="([^"]+)"/.exec((await call('GET', '/mfa')).body)?.[1] ?? '';
  const audit = async (action?: string) =>
    (
      await ctx.pool.query<{ action: string; detail: string | null }>(
        'SELECT action, detail FROM staff_audit_events WHERE ($1::text IS NULL OR action = $1) ORDER BY created_at, id',
        [action ?? null],
      )
    ).rows;

  const signInThroughSso = async (code: string) => {
    cookies.clear();
    const login = await call('GET', '/auth/login');
    const state = new URL(String(login.headers['location'])).searchParams.get('state') ?? '';
    return call('GET', `/auth/callback?code=${code}&state=${state}`);
  };
  const enrol = async (code: string) => {
    const csrf = await csrfFromMfa();
    const opts = await call('POST', '/mfa/register/options', { body: { code }, csrf });
    expect(opts.statusCode).toBe(200);
    return call('POST', '/mfa/register/verify', { body: { response: { id: 'x' } }, csrf });
  };
  const keyId = async () =>
    (
      await ctx.pool.query<{ credential_id: string }>(
        "SELECT k.credential_id FROM staff_security_keys k JOIN staff_users s ON s.id = k.staff_user_id WHERE s.auth_subject = 'sub-admin' AND k.revoked_at IS NULL LIMIT 1",
      )
    ).rows[0]?.credential_id ?? 'none';
  const hash = (c: string) => enrolmentCodeHash(c);

  beforeAll(async () => {
    ctx = await createTestDatabase();
    conn = connectSupport(new URL(`/${ctx.name}`, process.env['DATABASE_URL']).href, 4);
    const ins = async (sub: string, email: string, role: string) =>
      (
        await ctx.pool.query<{ id: string }>(
          'INSERT INTO staff_users (auth_subject, email, role) VALUES ($1,$2,$3) RETURNING id',
          [sub, email, role],
        )
      ).rows[0]?.id ?? '';
    adminId = await ins('sub-admin', 'admin@corp.test', 'admin');
    agentId = await ins('sub-agent', 'agent@corp.test', 'support');
    const another = await ins('sub-other', 'other@corp.test', 'admin');
    // Bootstrap through the database (break-glass), as the runbook says: first admin's code, issued by another admin row.
    for (const [who, code] of [
      [adminId, 'ADMIN-CODE-0001'],
      [agentId, 'AGENT-CODE-0001'],
    ] as const) {
      await ctx.pool.query(
        "INSERT INTO staff_enrolments (staff_user_id, code_hash, issued_by, expires_at) VALUES ($1,$2,$3, now() + interval '1 hour')",
        [who, hash(code), another],
      );
    }
    await ctx.pool.query(
      'INSERT INTO users (id, workos_user_id, email, legal_name, phone) VALUES ($1,$2,$3,$4,$5)',
      [consumer, 'user_consumer_1', 'c@x.test', 'Legal C', '555-0100'],
    );
    await ctx.pool.query(
      "INSERT INTO support_access_grants (id, user_id, scopes, expires_at) VALUES ($1, $2, ARRAY['account'], now() + interval '1 hour')",
      [grantId, consumer],
    );
    for (const [code, id] of [
      ['admin', idp()],
      ['agent', idp({ authSubject: 'sub-agent', email: 'agent@corp.test' })],
    ] as const)
      identities.set(code, id);
    identities.set('wrongorg', idp({ organizationId: 'org_users' }));
    identities.set('magic', idp({ authMethod: 'MagicAuth' }));
    identities.set('stranger', idp({ authSubject: 'sub-nobody', email: 'nobody@corp.test' }));
    app = await buildAdminApp({
      db: conn.db,
      sso,
      ssoPolicy: { staffOrganizationId: 'org_staff', emailDomain: 'corp.test' },
      webauthn: createWebAuthn({
        rpId: 'admin.corp.test',
        rpName: 'x',
        origin: ORIGIN,
        allowedAaguids: [AAGUID],
        lib: lib as never,
      }),
      providerSessions: {
        revokeAll: (id) => {
          if (providerFails) return Promise.reject(new Error('down'));
          providerRevoked.push(id);
          return Promise.resolve(2);
        },
      },
      sessionSecret: randomBytes(32).toString('base64'),
      now: () => clock,
    });
  });
  afterAll(async () => {
    await app.close();
    await conn.close();
    await ctx.drop();
  });

  it('answers 429 once one address has sent more than 120 requests in a minute (T-828 follow-up)', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 125; i += 1) {
      codes.push(
        (await app.inject({ method: 'GET', url: '/auth/login', remoteAddress: '10.9.9.9' }))
          .statusCode,
      );
    }
    expect(codes.slice(0, 120).every((c) => c !== 429)).toBe(true);
    expect(codes.slice(120)).toContain(429);
    // Another address is not held back by it.
    expect(
      (await app.inject({ method: 'GET', url: '/auth/login', remoteAddress: '10.9.9.10' }))
        .statusCode,
    ).not.toBe(429);
  });

  it('sends the browser to the identity provider with a sealed state cookie and refuses a replayed or forged state', async () => {
    cookies.clear();
    const login = await call('GET', '/auth/login');
    expect(login.statusCode).toBe(303);
    expect(String(login.headers['location'])).toMatch(/^https:\/\/idp\.test\/authorize\?state=/);
    expect(cookies.has('__Host-admin_state')).toBe(true);
    expect((await call('GET', '/auth/callback?code=admin&state=forged')).statusCode).toBe(403);
    expect((await call('GET', '/auth/callback?code=admin')).statusCode).toBe(403);
  });

  it('refuses a wrong organization, a non-SSO login and unknown staff, and records each', async () => {
    for (const code of ['wrongorg', 'magic', 'stranger']) {
      expect((await signInThroughSso(code)).statusCode).toBe(403);
      expect(cookies.has('__Host-admin_session')).toBe(false);
    }
    const failed = await audit('staff.sign_in_failed');
    expect(failed.map((f) => f.detail)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('wrong_organization'),
        expect.stringContaining('not_sso'),
        expect.stringContaining('unknown_staff'),
      ]),
    );
    expect(
      failed.every((f) => !f.detail?.includes('nobody@') && !f.detail?.includes('sub-nobody')),
    ).toBe(true);
  });

  it('gives an SSO-only session no access to the console', async () => {
    expect((await signInThroughSso('admin')).statusCode).toBe(303);
    expect((await call('GET', '/')).statusCode).toBe(303);
    expect((await call('GET', '/staff')).statusCode).toBe(401);
    expect((await call('GET', '/mfa')).body).toContain('Register security key');
  });

  it('enrols a key only with a valid code, the csrf token, an allowlisted AAGUID and a real attestation', async () => {
    await signInThroughSso('admin');
    const csrf = await csrfFromMfa();
    expect(
      (await call('POST', '/mfa/register/options', { body: { code: 'ADMIN-CODE-0001' } }))
        .statusCode,
    ).toBe(401); // no csrf
    // Wrong code: the key is refused and nothing is stored.
    await call('POST', '/mfa/register/options', { body: { code: 'WRONG-CODE-9999' }, csrf });
    expect(
      (await call('POST', '/mfa/register/verify', { body: { response: { id: 'x' } }, csrf }))
        .statusCode,
    ).toBe(403);
    // Other AAGUID and none attestation.
    nextAaguid = '99999999-2222-4333-8444-555555555555';
    await call('POST', '/mfa/register/options', { body: { code: 'ADMIN-CODE-0001' }, csrf });
    expect(
      (await call('POST', '/mfa/register/verify', { body: { response: { id: 'x' } }, csrf }))
        .statusCode,
    ).toBe(403);
    nextAaguid = AAGUID;
    nextFmt = 'none';
    await call('POST', '/mfa/register/options', { body: { code: 'ADMIN-CODE-0001' }, csrf });
    expect(
      (await call('POST', '/mfa/register/verify', { body: { response: { id: 'x' } }, csrf }))
        .statusCode,
    ).toBe(403);
    nextFmt = 'packed';
    // A challenge is single use.
    expect(
      (await call('POST', '/mfa/register/verify', { body: { response: { id: 'x' } }, csrf }))
        .statusCode,
    ).toBe(400);
    // The real thing.
    const done = await enrol('ADMIN-CODE-0001');
    expect(done.statusCode).toBe(200);
    expect((await ctx.pool.query('SELECT 1 FROM staff_security_keys')).rowCount).toBe(1);
    expect((await call('GET', '/')).statusCode).toBe(200);
    // The code cannot be used again.
    await signInThroughSso('admin');
    const csrf2 = await csrfFromMfa();
    await call('POST', '/mfa/register/options', { body: { code: 'ADMIN-CODE-0001' }, csrf: csrf2 });
    expect(
      (await call('POST', '/mfa/register/verify', { body: { response: { id: 'x' } }, csrf: csrf2 }))
        .statusCode,
    ).toBe(403);
    const actions = (await audit()).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['staff.key.enroll', 'staff.sign_in']));
  });

  it('signs in with the key, advancing the counter, and retires a key whose counter goes back', async () => {
    await signInThroughSso('admin');
    expect((await call('GET', '/mfa')).body).toContain('Use security key');
    const csrf = await csrfFromMfa();
    nextCounter = 5;
    await call('POST', '/mfa/assert/options', { csrf });
    expect(
      (
        await call('POST', '/mfa/assert/verify', {
          body: { response: { id: await keyId() } },
          csrf,
        })
      ).statusCode,
    ).toBe(200);
    expect((await call('GET', '/')).statusCode).toBe(200);
    // Replay with a lower counter.
    await signInThroughSso('admin');
    const csrf2 = await csrfFromMfa();
    nextCounter = 3;
    await call('POST', '/mfa/assert/options', { csrf: csrf2 });
    expect(
      (
        await call('POST', '/mfa/assert/verify', {
          body: { response: { id: await keyId() } },
          csrf: csrf2,
        })
      ).statusCode,
    ).toBe(403);
    expect((await audit('staff.key.clone_suspected')).length).toBe(1);
    expect((await call('GET', '/')).statusCode).toBe(303);
    // The retirement ended every session of the admin (the session epoch moved on) ...
    expect((await call('POST', '/mfa/assert/options', { csrf: csrf2 })).statusCode).toBe(401);
    // ... and with its only key retired the admin must be re-enrolled.
    await signInThroughSso('admin');
    const csrf3 = await csrfFromMfa();
    expect((await call('POST', '/mfa/assert/options', { csrf: csrf3 })).statusCode).toBe(409);
  });

  it('lets an admin add staff, issue an enrolment code once, and disable; support staff cannot', async () => {
    // Re-enrol the admin with a fresh code issued by the other admin (database).
    await ctx.pool.query(
      "INSERT INTO staff_enrolments (staff_user_id, code_hash, issued_by, expires_at) SELECT $1,$2,id,now()+interval '1 hour' FROM staff_users WHERE auth_subject='sub-other'",
      [adminId, hash('ADMIN-CODE-0002')],
    );
    await signInThroughSso('admin');
    expect((await enrol('ADMIN-CODE-0002')).statusCode).toBe(200);
    const csrf =
      (await call('GET', '/staff')).body.match(/name="_csrf" value="([^"]+)"/)?.[1] ?? '';
    expect(csrf).not.toBe('');
    expect(
      (
        await call('POST', '/staff', {
          form: { email: 'new@corp.test', authSubject: 'sub-new', role: 'support' },
        })
      ).statusCode,
    ).toBe(400); // no csrf
    expect(
      (
        await call('POST', '/staff', {
          form: { _csrf: csrf, email: 'x@evil.test', authSubject: 's', role: 'support' },
        })
      ).statusCode,
    ).toBe(400); // wrong domain
    expect(
      (
        await call('POST', '/staff', {
          form: { _csrf: csrf, email: 'new@corp.test', authSubject: 'sub-new', role: 'support' },
        })
      ).statusCode,
    ).toBe(303);
    expect(
      (
        await call('POST', '/staff', {
          form: { _csrf: csrf, email: 'dup@corp.test', authSubject: 'sub-new', role: 'support' },
        })
      ).statusCode,
    ).toBe(409);
    const list = await call('GET', '/staff');
    expect(list.body).toContain('new@corp.test');
    const newId =
      (
        await ctx.pool.query<{ id: string }>(
          "SELECT id FROM staff_users WHERE auth_subject='sub-new'",
        )
      ).rows[0]?.id ?? '';
    const issued = await call('POST', `/staff/${newId}/enrol`, { form: { _csrf: csrf } });
    expect(issued.statusCode).toBe(200);
    const code = /<code>([A-Z2-9-]+)<\/code>/.exec(issued.body)?.[1] ?? '';
    expect(code).toMatch(/^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);
    const stored = await ctx.pool.query<{ code_hash: string }>(
      'SELECT code_hash FROM staff_enrolments WHERE staff_user_id = $1',
      [newId],
    );
    expect(stored.rows[0]?.code_hash).toBe(
      createHash('sha256').update(code.replaceAll('-', '')).digest('hex'),
    );
    expect((await call('GET', '/staff')).body).not.toContain(code);
    // Disabling takes effect on the next request of that member and of any session of theirs.
    expect(
      (await call('POST', `/staff/${newId}/disable`, { form: { _csrf: csrf } })).statusCode,
    ).toBe(303);
    expect(
      (
        await ctx.pool.query<{ disabled_at: Date | null }>(
          'SELECT disabled_at FROM staff_users WHERE id = $1',
          [newId],
        )
      ).rows[0]?.disabled_at,
    ).not.toBeNull();
    // A support member signs in (own key) and is refused the staff pages.
    await signInThroughSso('agent');
    expect((await enrol('AGENT-CODE-0001')).statusCode).toBe(200);
    expect((await call('GET', '/')).statusCode).toBe(200);
    expect((await call('GET', '/staff')).statusCode).toBe(403);
    expect((await call('GET', '/outbox')).statusCode).toBe(403);
    expect(
      (await call('POST', '/outbox/requeue', { form: { id: grantId, ticketRef: 'X-1' } }))
        .statusCode,
    ).toBe(403);
    // T-950: support staff cannot see or lift a crawl pause either.
    expect((await call('GET', '/crawl')).statusCode).toBe(403);
    // T-860 AC 2: the work queue opens for them but lists none of the admin-only kinds, no row
    // and no count of one.
    const agentQueue = await call('GET', '/queue');
    expect(agentQueue.statusCode).toBe(200);
    expect(agentQueue.body).toContain('Nothing is waiting');
    expect(agentQueue.body).not.toContain('<code>');
    expect((await call('GET', '/boards')).statusCode).toBe(403);
    expect((await call('GET', '/crawl/board?ats=greenhouse&slug=x')).statusCode).toBe(403);
    // T-971: nor the source finder's report.
    expect((await call('GET', '/crawl/sources')).statusCode).toBe(403);
    expect(
      (await call('POST', '/crawl/clear', { form: { id: grantId, ticketRef: 'X-1' } })).statusCode,
    ).toBe(403);
    // T-959 part 3: nor the send routes, as a page or as its export.
    expect((await call('GET', '/send-routes')).statusCode).toBe(403);
    expect((await call('GET', '/send-routes.json')).statusCode).toBe(403);
  });

  it('ends a session at once when the member is disabled', async () => {
    expect((await call('GET', '/')).statusCode).toBe(200); // the support member from the last test
    await ctx.pool.query(
      "UPDATE staff_users SET disabled_at = now() WHERE auth_subject = 'sub-agent'",
    );
    expect((await call('GET', '/')).statusCode).toBe(303);
    expect((await call('GET', '/auth/login')).statusCode).toBe(303);
    expect((await signInThroughSso('agent')).statusCode).toBe(403);
  });

  it('shows consented grants and their scoped views, audited, and ends a user’s sessions with no grant', async () => {
    await signInThroughSso('admin');
    const csrf0 = await csrfFromMfa();
    nextCounter = 500;
    await call('POST', '/mfa/assert/options', { csrf: csrf0 });
    expect(
      (
        await call('POST', '/mfa/assert/verify', {
          body: { response: { id: await keyId() } },
          csrf: csrf0,
        })
      ).statusCode,
    ).toBe(200);
    const inbox = await call('GET', '/grants');
    expect(inbox.statusCode).toBe(200);
    expect(inbox.body).toContain(`/grants/${grantId}`);
    const view = await call('GET', `/grants/${grantId}`);
    expect(view.statusCode).toBe(200);
    expect(view.body).toContain('user_status');
    expect(view.body).not.toContain('c@x.test'); // no contact data in the account scope
    const viewed = await ctx.pool.query(
      "SELECT 1 FROM audit_events WHERE user_id = $1 AND action = 'support.data.view'",
      [consumer],
    );
    expect(viewed.rowCount).toBe(1);
    // A grant that does not exist (or is not available) is a plain 404.
    expect((await call('GET', '/grants/6a1a6f0e-1b0e-4a6e-9a3e-0c6f2f1b7aff')).statusCode).toBe(
      404,
    );
    // Revoking sessions: csrf is required, then the database and the provider are both told.
    const csrf =
      (await call('GET', '/sessions')).body.match(/name="_csrf" value="([^"]+)"/)?.[1] ?? '';
    const form = { userId: consumer, reason: 'suspected_compromise' };
    expect((await call('POST', '/sessions/revoke', { form })).statusCode).toBe(400);
    providerFails = true;
    const failed = await call('POST', '/sessions/revoke', { form: { ...form, _csrf: csrf } });
    expect(failed.statusCode).toBe(502);
    expect(providerRevoked).toEqual([]);
    providerFails = false;
    const ok = await call('POST', '/sessions/revoke', { form: { ...form, _csrf: csrf } });
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toContain('2 sign-in session');
    expect(providerRevoked).toEqual(['user_consumer_1']);
    const revoked = await ctx.pool.query(
      "SELECT actor FROM audit_events WHERE user_id = $1 AND action = 'support.sessions.revoke'",
      [consumer],
    );
    expect(revoked.rowCount).toBe(2);
    expect(
      (
        await call('POST', '/sessions/revoke', {
          form: { _csrf: csrf, userId: '6a1a6f0e-1b0e-4a6e-9a3e-0c6f2f1b7aee', reason: 'abuse' },
        })
      ).statusCode,
    ).toBe(404);

    // T-508: lifting a duplicate-card block needs the user's grant, a ticket and csrf.
    await ctx.pool.query(
      `INSERT INTO subscriptions (user_id, stripe_customer_id, stripe_subscription_id, status, blocked_reason)
       VALUES ($1, 'cus_adm', 'sub_adm1', 'canceled', 'duplicate_payment_method')`,
      [consumer],
    );
    await ctx.pool.query(
      "INSERT INTO payment_fingerprints (user_id, stripe_subscription_id, fingerprint_hmac, active) VALUES ($1, 'sub_adm1', '\\x01', false)",
      [consumer],
    );
    const billingCsrf =
      (await call('GET', '/billing')).body.match(/name="_csrf" value="([^"]+)"/)?.[1] ?? '';
    const allowForm = { userId: consumer, grantId, ticketRef: 'SUP-7' };
    expect((await call('POST', '/billing/allow-card', { form: allowForm })).statusCode).toBe(400);
    expect(
      (
        await call('POST', '/billing/allow-card', {
          form: { ...allowForm, ticketRef: 'no ticket', _csrf: billingCsrf },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await call('POST', '/billing/allow-card', {
          form: {
            ...allowForm,
            grantId: '6a1a6f0e-1b0e-4a6e-9a3e-0c6f2f1b7aff',
            _csrf: billingCsrf,
          },
        })
      ).statusCode,
    ).toBe(404);
    const allowed = await call('POST', '/billing/allow-card', {
      form: { ...allowForm, _csrf: billingCsrf },
    });
    expect(allowed.statusCode).toBe(200);
    expect(allowed.body).toContain('1 blocked subscription');
    const lifted = await ctx.pool.query(
      "SELECT 1 FROM audit_events WHERE user_id = $1 AND action = 'support.billing.allow_card' AND reason = 'support_ticket'",
      [consumer],
    );
    expect(lifted.rowCount).toBe(1);
  });

  it('lists dead outbox rows for an admin without payloads and requeues one with a ticket (T-711)', async () => {
    const dead = await ctx.pool.query<{ id: string }>(
      `INSERT INTO outbox (user_id, topic, payload, idempotency_key, status, attempts, last_error_code)
       VALUES ($1, 'workflow.ghost_timer', $2, 'k:admin-dead', 'dead', 8, 'Timeout') RETURNING id`,
      [consumer, JSON.stringify({ applicationId: grantId, userId: consumer, days: 7 })],
    );
    const id = dead.rows[0]?.id ?? '';
    await signInThroughSso('admin');
    const csrf0 = await csrfFromMfa();
    nextCounter = 700;
    await call('POST', '/mfa/assert/options', { csrf: csrf0 });
    await call('POST', '/mfa/assert/verify', {
      body: { response: { id: await keyId() } },
      csrf: csrf0,
    });
    // T-860 AC 1: the dead task is in the one work queue, with its summary row, and names no person.
    const queue = await call('GET', '/queue');
    expect(queue.statusCode).toBe(200);
    expect(queue.body).toContain('Work queue');
    expect(queue.body).toContain(id);
    expect(queue.body).toContain('Due within 24 hours');
    expect(queue.body).not.toContain(consumer);
    const list = await call('GET', '/outbox');
    expect(list.statusCode).toBe(200);
    expect(list.body).toContain(id);
    expect(list.body).toContain('workflow.ghost_timer');
    expect(list.body).toContain('Timeout');
    expect(list.body).not.toContain(consumer); // neither the user nor the payload
    const csrf = list.body.match(/name="_csrf" value="([^"]+)"/)?.[1] ?? '';
    const form = { id, ticketRef: 'SUP-9' };
    expect((await call('POST', '/outbox/requeue', { form })).statusCode).toBe(400);
    expect(
      (await call('POST', '/outbox/requeue', { form: { ...form, ticketRef: 'no!', _csrf: csrf } }))
        .statusCode,
    ).toBe(400);
    const ok = await call('POST', '/outbox/requeue', { form: { ...form, _csrf: csrf } });
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toContain('Requeued');
    expect(ok.body).not.toContain(id); // no longer dead
    expect(
      (await call('POST', '/outbox/requeue', { form: { ...form, _csrf: csrf } })).statusCode,
    ).toBe(404);
    const row = await ctx.pool.query<{ status: string; attempts: number }>(
      'SELECT status, attempts FROM outbox WHERE id = $1',
      [id],
    );
    expect(row.rows[0]).toEqual({ status: 'pending', attempts: 0 });
    const audited = await ctx.pool.query(
      "SELECT 1 FROM audit_events WHERE user_id = $1 AND action = 'support.outbox.requeue' AND target_id = $2 AND actor = $3",
      [consumer, id, `support:${adminId}`],
    );
    expect(audited.rowCount).toBe(1);
  });

  it('T-950: an admin lists paused crawl boards and lifts one pause with a ticket, audited', async () => {
    const paused = await ctx.pool.query<{ id: string }>(
      `INSERT INTO company_boards (ats, slug, paused_until, paused_reason, pause_count)
       VALUES ('greenhouse', 'admin-paused', now() + interval '7 days', 'robots_disallowed', 1)
       RETURNING id`,
    );
    const id = paused.rows[0]?.id ?? '';
    await signInThroughSso('admin');
    const csrf0 = await csrfFromMfa();
    nextCounter = 800;
    await call('POST', '/mfa/assert/options', { csrf: csrf0 });
    await call('POST', '/mfa/assert/verify', {
      body: { response: { id: await keyId() } },
      csrf: csrf0,
    });
    // T-959 part 3: the same admin reads the send routes; the page has no form and changes nothing.
    const held = { ats: 'ashby', route: 'runner' } as const;
    await setSendRouteAgeForTest(ctx.pool, { ...held, audience: 'owner', changedHoursAgo: 80 });
    const routes = await call('GET', '/send-routes');
    expect(routes.statusCode).toBe(200);
    expect(routes.body).toContain('Record complete: no');
    expect(routes.body).toContain('Held since');
    expect(routes.body).not.toContain('action="/send-routes');
    const exported = JSON.parse((await call('GET', '/send-routes.json')).body) as {
      routes: { ats: string; route: string; audience: string; heldSince: string | null }[];
    };
    // Two for each of the three hiring systems, and the in-app one (T-969).
    expect(exported.routes).toHaveLength(7);
    expect(exported.routes.filter((r) => r.heldSince !== null).map((r) => r.ats)).toEqual([
      'ashby',
    ]);
    expect(
      (await call('POST', '/send-routes', { form: { audience: 'everyone' } })).statusCode,
    ).toBe(404);
    await setSendRouteAgeForTest(ctx.pool, { ...held, audience: 'nobody', changedHoursAgo: 0 });
    // T-971 D6: the same administrator reads the source finder's weekly figures.
    await ctx.pool.query(
      `INSERT INTO source_finder_reports (week_start, figures) VALUES ('2026-12-21', $1::jsonb)`,
      [
        JSON.stringify({
          weekStart: '2026-12-21',
          added: { homepage: 4 },
          rejected: { homepage: { no_jobs: 2 }, common_crawl: { 'not_live<script>': 1 } },
          duplicates: 3,
          moved: 1,
          dead: { homepage: { accepted: 20, dead: 5 } },
          budget: {
            homepage: { runs: 28, requests: 900, bytes: 2_500_000, maxRequests: 60, maxBytes: 1 },
          },
        }),
      ],
    );
    const sources = await call('GET', '/crawl/sources');
    expect(sources.statusCode).toBe(200);
    expect(sources.body).toContain('Week of 2026-12-21');
    expect(sources.body).toContain('no_jobs 2');
    expect(sources.body).toContain('25% (5 of 20)');
    expect(sources.body).toContain('28 runs, 900 requests, 2.5 MB');
    expect(sources.body).toContain('Duplicates found: 3.');
    expect(sources.body).not.toContain('<script>');
    const list = await call('GET', '/crawl');
    expect(list.statusCode).toBe(200);
    expect(list.body).toContain(id);
    expect(list.body).toContain('robots_disallowed');
    const csrf = list.body.match(/name="_csrf" value="([^"]+)"/)?.[1] ?? '';
    const form = { id, ticketRef: 'SUP-77' };
    expect((await call('POST', '/crawl/clear', { form })).statusCode).toBe(400);
    expect(
      (await call('POST', '/crawl/clear', { form: { ...form, ticketRef: 'no!', _csrf: csrf } }))
        .statusCode,
    ).toBe(400);
    const ok = await call('POST', '/crawl/clear', { form: { ...form, _csrf: csrf } });
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toContain('Pause lifted');
    expect(ok.body).not.toContain(id); // no longer paused
    expect(
      (await call('POST', '/crawl/clear', { form: { ...form, _csrf: csrf } })).statusCode,
    ).toBe(404);
    const audited = await ctx.pool.query(
      "SELECT 1 FROM audit_events WHERE user_id IS NULL AND action = 'crawl.pause_cleared' AND target_id = $1 AND actor = $2",
      [id, `support:${adminId}`],
    );
    expect(audited.rowCount).toBe(1);
  });

  it('T-894 AC 4: an admin lists unconfirmed boards and withdraws one with a ticket; support staff cannot', async () => {
    const made = await ctx.pool.query<{ id: string }>(
      `INSERT INTO company_boards (ats, slug, confirmed_via, discovered_via)
       VALUES ('greenhouse', 'admin-unconfirmed', 'domain_link', 'user') RETURNING id`,
    );
    const id = made.rows[0]?.id ?? '';
    await ctx.pool.query(`UPDATE company_boards SET confirmed_via = NULL WHERE id = $1`, [id]);
    await signInThroughSso('admin');
    const csrf0 = await csrfFromMfa();
    nextCounter = 900;
    await call('POST', '/mfa/assert/options', { csrf: csrf0 });
    await call('POST', '/mfa/assert/verify', {
      body: { response: { id: await keyId() } },
      csrf: csrf0,
    });
    const list = await call('GET', '/boards');
    expect(list.statusCode).toBe(200);
    expect(list.body).toContain(id);
    const csrf = list.body.match(/name="_csrf" value="([^"]+)"/)?.[1] ?? '';
    const form = { id, ticketRef: 'SUP-94' };
    expect((await call('POST', '/boards/unconfirm', { form })).statusCode).toBe(400);
    const ok = await call('POST', '/boards/unconfirm', { form: { ...form, _csrf: csrf } });
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toContain('withdrawn by staff');
    const audited = await ctx.pool.query(
      "SELECT 1 FROM audit_events WHERE user_id IS NULL AND action = 'board.unconfirmed' AND target_id = $1 AND actor = $2",
      [id, `support:${adminId}`],
    );
    expect(audited.rowCount).toBe(1);
  });

  it('T-828 AC 4: an admin finds a board, pauses it, and retires it only with the slug typed again; support staff cannot', async () => {
    const made = await ctx.pool.query<{ id: string }>(
      `INSERT INTO company_boards (ats, slug) VALUES ('greenhouse', 'admin-crawl-board') RETURNING id`,
    );
    const id = made.rows[0]?.id ?? '';
    await signInThroughSso('admin');
    const csrf0 = await csrfFromMfa();
    nextCounter = 1000;
    await call('POST', '/mfa/assert/options', { csrf: csrf0 });
    await call('POST', '/mfa/assert/verify', {
      body: { response: { id: await keyId() } },
      csrf: csrf0,
    });
    const overview = await call('GET', '/crawl');
    expect(overview.statusCode).toBe(200);
    expect(overview.body).toContain('The four measures');
    expect(overview.body).toContain('Worst boards');
    const found = await call('GET', '/crawl/board?ats=greenhouse&slug=admin-crawl-board');
    expect(found.statusCode).toBe(200);
    expect(found.body).toContain(id);
    const csrf = found.body.match(/name="_csrf" value="([^"]+)"/)?.[1] ?? '';
    const base = { id, ats: 'greenhouse', lookup: 'admin-crawl-board', ticketRef: 'SUP-28' };
    expect(
      (await call('POST', '/crawl/board/pause', { form: { ...base, days: '7' } })).statusCode,
    ).toBe(400);
    expect(
      (await call('POST', '/crawl/board/pause', { form: { ...base, days: '5', _csrf: csrf } }))
        .statusCode,
    ).toBe(400);
    const paused = await call('POST', '/crawl/board/pause', {
      form: { ...base, days: '30', _csrf: csrf },
    });
    expect(paused.statusCode).toBe(200);
    expect(paused.body).toContain('Done.');
    const again = await call('POST', '/crawl/board/pause', {
      form: { ...base, days: '30', _csrf: csrf },
    });
    expect(again.body).toContain('already paused');
    const wrong = await call('POST', '/crawl/board/retire', {
      form: { ...base, slug: 'other', _csrf: csrf },
    });
    expect(wrong.statusCode).toBe(400);
    const retired = await call('POST', '/crawl/board/retire', {
      form: { ...base, slug: 'admin-crawl-board', _csrf: csrf },
    });
    expect(retired.body).toContain('Done.');
    expect(retired.body).toContain('Restore');
    const audited = await ctx.pool.query(
      "SELECT 1 FROM audit_events WHERE user_id IS NULL AND action IN ('crawl.pause', 'crawl.retire') AND target_id = $1 AND actor = $2",
      [id, `support:${adminId}`],
    );
    expect(audited.rowCount).toBe(2);
  });

  it('expires an idle session and sends security headers on every response', async () => {
    await signInThroughSso('admin');
    expect((await call('GET', '/mfa')).statusCode).toBe(200);
    clock += 31 * 60_000;
    const stale = await call('GET', '/mfa');
    expect(stale.statusCode).toBe(303);
    const res = await call('GET', '/healthz');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-frame-options']).toBe('DENY');
  });
});
