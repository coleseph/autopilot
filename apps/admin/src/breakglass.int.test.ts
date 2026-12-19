/**
 * Break-glass request, approval and collection through the admin app against real Postgres, with a
 * fake broker (docs/design/T-512.md section 6). The broker's own table and role live in infra.
 */
import { randomBytes } from 'node:crypto';
import { connectSupport, type SupportConnection } from '@autopilot/db/support';
import { createTestDatabase, type TestDatabase } from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAdminApp } from './app.js';
import {
  approvalRefusal,
  issueRefusal,
  type BreakglassBroker,
  type BreakglassRecord,
} from './breakglass.js';
import type { SsoIdentity, StaffSso } from './sso.js';
import { createWebAuthn } from './webauthn.js';

const AAGUID = '11111111-2222-4333-8444-555555555555';
const START = 1_800_000_000_000;

describe.skipIf(process.env['DATABASE_URL'] === undefined)(
  'break-glass console (T-512 2c-2)',
  () => {
    let db: TestDatabase;
    let conn: SupportConnection;
    let clock = START;
    let counter = 10;
    const ids: Record<string, string> = {};
    const records = new Map<string, BreakglassRecord>();
    let issued = 0;
    const broker: BreakglassBroker = {
      create: (r) => {
        records.set(r.id, r);
        return Promise.resolve();
      },
      list: () => Promise.resolve([...records.values()].reverse()),
      get: (id) => Promise.resolve(records.get(id) ?? null),
      approve: (id, approverId) => {
        const r = records.get(id);
        if (r === undefined) return Promise.resolve({ ok: false, reason: 'not_found' });
        const refusal = approvalRefusal(r, approverId, clock);
        if (refusal !== null) return Promise.resolve({ ok: false, reason: refusal });
        const next = { ...r, status: 'approved' as const, approverId, approvedAt: clock };
        records.set(id, next);
        return Promise.resolve({ ok: true, value: next });
      },
      issue: (id, requesterId) => {
        const r = records.get(id);
        if (r === undefined) return Promise.resolve({ ok: false, reason: 'not_found' });
        const refusal = issueRefusal(r, requesterId, clock);
        if (refusal !== null) return Promise.resolve({ ok: false, reason: refusal });
        records.set(id, { ...r, status: 'issued', issuedAt: clock });
        issued += 1;
        return Promise.resolve({
          ok: true,
          value: {
            accessKeyId: 'ASIATEST',
            secretAccessKey: 'secret-test',
            sessionToken: 'token-test',
            expiresAt: clock + r.durationMinutes * 60_000,
            region: 'us-east-1',
          },
        });
      },
    };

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
    const secret = randomBytes(32).toString('base64');
    let app: Awaited<ReturnType<typeof buildAdminApp>>;
    let bare: Awaited<ReturnType<typeof buildAdminApp>>;

    type Who = 'alice' | 'bob' | 'carol';
    const jars = new Map<Who, Map<string, string>>();
    const call = async (
      who: Who,
      method: 'GET' | 'POST',
      url: string,
      opts: { json?: unknown; form?: Record<string, string>; csrf?: string; on?: typeof app } = {},
    ) => {
      const jar = jars.get(who) ?? new Map<string, string>();
      jars.set(who, jar);
      const res = await (opts.on ?? app).inject({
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
    const csrfOf = async (who: Who, path = '/breakglass') =>
      /name="csrf" content="([^"]+)"/.exec((await call(who, 'GET', path)).body)?.[1] ?? '';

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
    const audit = async (action: string) =>
      (
        await db.pool.query<{ detail: string | null; staff_user_id: string }>(
          'SELECT detail, staff_user_id FROM staff_audit_events WHERE action = $1 ORDER BY created_at, id',
          [action],
        )
      ).rows;
    const request = async (who: Who, over: Record<string, string> = {}) => {
      const csrf = await csrfOf(who);
      const res = await call(who, 'POST', '/breakglass/request', {
        form: {
          _csrf: csrf,
          incidentId: 'INC-1042',
          reason: 'Stuck migration blocks sign-ups',
          environment: 'prod',
          durationMinutes: '60',
          ...over,
        },
      });
      return { res, id: [...records.keys()].at(-1) ?? '' };
    };
    const approve = async (who: Who, id: string, optionsFor = id) => {
      const csrf = await csrfOf(who);
      const opts = await call(who, 'POST', `/breakglass/${optionsFor}/approve/options`, { csrf });
      if (opts.statusCode !== 200) return opts;
      return call(who, 'POST', `/breakglass/${id}/approve/verify`, {
        json: { response: { id: `cred-${who}` } },
        csrf,
      });
    };

    beforeAll(async () => {
      db = await createTestDatabase();
      conn = connectSupport(new URL(`/${db.name}`, process.env['DATABASE_URL']).href, 4);
      const people: [Who, string][] = [
        ['alice', 'support'],
        ['bob', 'admin'],
        ['carol', 'admin'],
      ];
      for (const [who, role] of people) {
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
      const common = {
        db: conn.db,
        sso,
        ssoPolicy: { staffOrganizationId: 'org_staff', emailDomain: 'corp.test' },
        webauthn,
        providerSessions: { revokeAll: () => Promise.resolve(0) },
        sessionSecret: secret,
        now: () => clock,
      };
      app = await buildAdminApp({ ...common, breakglass: broker });
      bare = await buildAdminApp(common);
      for (const who of ['alice', 'bob', 'carol'] as const) await signIn(who);
    });
    afterAll(async () => {
      await app.close();
      await bare.close();
      await conn.close();
      await db.drop();
    });

    it('answers 404 where no broker is configured', async () => {
      expect((await call('bob', 'GET', '/breakglass', { on: bare })).statusCode).toBe(404);
    });

    it('records a request with the reason in the staff audit and lists it as pending', async () => {
      const { res, id } = await request('alice');
      expect(res.statusCode).toBe(200);
      expect(records.get(id)).toMatchObject({
        status: 'pending',
        requesterId: ids['alice'],
        environment: 'prod',
        durationMinutes: 60,
      });
      expect(JSON.stringify(records.get(id))).not.toContain('Stuck migration');
      const rows = await audit('breakglass.request');
      expect(rows).toHaveLength(1);
      expect(rows[0]?.detail).toContain('incident=INC-1042');
      expect(rows[0]?.detail).toContain('reason=Stuck migration blocks sign-ups');
      expect((await call('bob', 'GET', '/breakglass')).body).toContain('INC-1042');
    });

    it('rejects a bad incident id, a short reason and a duration over two hours', async () => {
      const before = records.size;
      for (const over of [
        { incidentId: 'x' },
        { reason: 'short' },
        { durationMinutes: '121' },
        { durationMinutes: '5' },
        { environment: 'dev' },
      ]) {
        expect((await request('alice', over)).res.statusCode).toBe(400);
      }
      expect(records.size).toBe(before);
    });

    it('refuses a request without the csrf token', async () => {
      const res = await call('alice', 'POST', '/breakglass/request', {
        form: {
          incidentId: 'INC-9',
          reason: 'no token at all here',
          environment: 'prod',
          durationMinutes: '30',
        },
      });
      expect(res.statusCode).toBe(400);
    });

    it('refuses self-approval, and approval by support staff', async () => {
      const { id } = await request('bob');
      expect((await approve('bob', id)).statusCode).toBe(409);
      expect((await approve('alice', id)).statusCode).toBe(401);
      expect(records.get(id)?.status).toBe('pending');
      expect(await audit('breakglass.approve')).toHaveLength(0);
    });

    it('approves with a fresh key assertion from a different admin, and audits it', async () => {
      const { id } = await request('alice', { incidentId: 'INC-2000' });
      const before = counter;
      const res = await approve('carol', id);
      expect(res.statusCode).toBe(200);
      expect(counter).toBeGreaterThan(before);
      expect(records.get(id)).toMatchObject({ status: 'approved', approverId: ids['carol'] });
      const rows = await audit('breakglass.approve');
      expect(rows.at(-1)?.staff_user_id).toBe(ids['carol']);
      expect(rows.at(-1)?.detail).toContain(`request=${id}`);
    });

    it('binds the challenge to one request and uses it once', async () => {
      const a = await request('alice', { incidentId: 'INC-3000' });
      const b = await request('alice', { incidentId: 'INC-3001' });
      // Options for A, verify for B.
      expect((await approve('carol', b.id, a.id)).statusCode).toBe(400);
      expect(records.get(b.id)?.status).toBe('pending');
      // A replayed verify with no new options.
      const csrf = await csrfOf('carol');
      await call('carol', 'POST', `/breakglass/${a.id}/approve/options`, { csrf });
      const ok = await call('carol', 'POST', `/breakglass/${a.id}/approve/verify`, {
        json: { response: { id: 'cred-carol' } },
        csrf,
      });
      expect(ok.statusCode).toBe(200);
      const replay = await call('carol', 'POST', `/breakglass/${a.id}/approve/verify`, {
        json: { response: { id: 'cred-carol' } },
        csrf,
      });
      expect(replay.statusCode).toBe(400);
    });

    it('refuses a key that does not belong to the approver', async () => {
      const { id } = await request('alice', { incidentId: 'INC-4000' });
      const csrf = await csrfOf('carol');
      await call('carol', 'POST', `/breakglass/${id}/approve/options`, { csrf });
      const res = await call('carol', 'POST', `/breakglass/${id}/approve/verify`, {
        json: { response: { id: 'cred-bob' } },
        csrf,
      });
      expect(res.statusCode).toBe(403);
      expect(records.get(id)?.status).toBe('pending');
    });

    it('refuses approval after fifteen minutes', async () => {
      const { id } = await request('alice', { incidentId: 'INC-5000' });
      clock += 16 * 60_000;
      expect((await approve('carol', id)).statusCode).toBe(409);
      expect(records.get(id)?.status).toBe('pending');
      clock = START + 16 * 60_000;
    });

    const collect = async (who: Who, id: string, optionsFor = id, key = `cred-${who}`) => {
      const csrf = await csrfOf(who);
      const opts = await call(who, 'POST', `/breakglass/${optionsFor}/issue/options`, { csrf });
      if (opts.statusCode !== 200) return opts;
      return call(who, 'POST', `/breakglass/${id}/issue/verify`, {
        json: { response: { id: key } },
        csrf,
      });
    };
    const approved = async (incidentId: string) => {
      const { id } = await request('alice', { incidentId });
      expect((await approve('bob', id)).statusCode).toBe(200);
      return id;
    };

    it('hands the credentials to the requester once, after a fresh key assertion, and to nobody else', async () => {
      const id = await approved('INC-6000');
      expect((await collect('bob', id)).statusCode).toBe(409);
      expect(issued).toBe(0);
      const before = counter;
      const got = await collect('alice', id);
      expect(got.statusCode).toBe(200);
      expect(counter).toBeGreaterThan(before);
      expect(got.json()).toMatchObject({ ok: true, credentials: { accessKeyId: 'ASIATEST' } });
      expect(got.headers['cache-control']).toBe('no-store');
      const again = await collect('alice', id);
      expect(again.statusCode).toBe(409);
      expect(again.body).not.toContain('ASIATEST');
      expect(issued).toBe(1);
      const rows = await audit('breakglass.issue');
      expect(rows).toHaveLength(1);
      expect(rows[0]?.staff_user_id).toBe(ids['alice']);
      expect(rows[0]?.detail).toContain(`approver=${ids['bob']}`);
    });

    it('refuses collection with no assertion, a challenge for another request, a replay, an approve challenge or the wrong key', async () => {
      const id = await approved('INC-6100');
      const other = await approved('INC-6101');
      const csrf = await csrfOf('alice');
      const verify = (target: string, key = 'cred-alice') =>
        call('alice', 'POST', `/breakglass/${target}/issue/verify`, {
          json: { response: { id: key } },
          csrf,
        });
      const base = issued;
      // No options were issued: nothing to verify against.
      expect((await verify(id)).statusCode).toBe(400);
      // Options for one request, verify for another.
      await call('alice', 'POST', `/breakglass/${other}/issue/options`, { csrf });
      expect((await verify(id)).statusCode).toBe(400);
      // The challenge was consumed by that attempt.
      expect((await verify(other)).statusCode).toBe(400);
      // An approve challenge does not open collection.
      await call('alice', 'POST', `/breakglass/${id}/approve/options`, { csrf });
      expect((await verify(id)).statusCode).toBe(400);
      // The wrong key.
      await call('alice', 'POST', `/breakglass/${id}/issue/options`, { csrf });
      expect((await verify(id, 'cred-bob')).statusCode).toBe(403);
      // A replayed verify after a good one.
      await call('alice', 'POST', `/breakglass/${id}/issue/options`, { csrf });
      expect((await verify(id)).statusCode).toBe(200);
      expect((await verify(id)).statusCode).toBe(400);
      expect(issued).toBe(base + 1);
      expect(records.get(other)?.status).toBe('approved');
    });

    it('does not collect credentials for a request that was never approved, or without the csrf token', async () => {
      const { id } = await request('alice', { incidentId: 'INC-7000' });
      const before = issued;
      expect((await collect('alice', id)).statusCode).toBe(409);
      const ready = await approved('INC-7001');
      const res = await call('alice', 'POST', `/breakglass/${ready}/issue/options`);
      expect(res.statusCode).toBe(401);
      expect(issued).toBe(before);
    });

    it('keeps the database rules: only an admin with a key approves, and only known actions record', async () => {
      const fn = (who: string, action: string) =>
        db.pool.query('SELECT staff_breakglass_record($1::uuid, $2, $3)', [ids[who], action, 'x']);
      await expect(fn('alice', 'breakglass.approve')).rejects.toThrow(/required/);
      await expect(fn('alice', 'staff.disable')).rejects.toThrow(/not allowed/);
      await expect(fn('bob', 'breakglass.approve')).resolves.toBeDefined();
      await db.pool.query(
        'UPDATE staff_security_keys SET revoked_at = now() WHERE staff_user_id = $1',
        [ids['carol']],
      );
      await expect(fn('carol', 'breakglass.request')).rejects.toThrow(/required/);
    });
  },
);
