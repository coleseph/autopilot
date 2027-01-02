/**
 * T-965 part 2: the employer API over a real database, connected as the deployed employer login.
 * - AC 3 (route half): every organisation route answers 404 for another organisation's id, the
 *   same as for a random id, and an id from another organisation inside one's own path changes
 *   nothing (404).
 * - D7: owner-only routes answer 403 to a recruiter or viewer.
 * - The membership is checked on every request: a removed member's next request is refused
 *   without waiting for the session to end (watchdog condition 7 on #741).
 * - Sign-in state: no principal is 401; an unsafe method without the CSRF token is 403.
 * - The whole flow: create an organisation, invite, accept once, change a role, the last owner
 *   cannot leave, revoke.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { employerRoutes } from '@autopilot/contracts/employer';
import { employerSignIn, withEmployerTx } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDatabase,
  type TestDatabase,
} from '@autopilot/db/testing';
import { MemoryKv } from '@autopilot/kv';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeProvider } from '../auth/fake-provider';
import { buildEmployerApp } from './app';
import { deriveEmployerSecrets } from './session';
import type { EmployerDeps, EmployerPrincipal } from './types';

const CSRF = 'csrf-employer';
const people = {
  owner: randomUUID(),
  recruiter: randomUUID(),
  viewer: randomUUID(),
  other: randomUUID(),
  invitee: randomUUID(),
};
const orgA = randomUUID();
const orgB = randomUUID();

/** A valid body for each route that does not take the member or invitation one. */
const BODIES: Readonly<Record<string, unknown>> = {
  'employer.claims.create': { domain: 'x.example', method: 'dns' },
  'employer.affiliations.create': { schoolName: 'State U' },
  'employer.affiliations.end': { reason: 'school_ended' },
  'employer.jobs.create': { title: 'A job' },
  'employer.jobs.update': { title: 'A job' },
  'employer.jobs.form': { libraryVersion: 1, questions: [], voluntaryBlock: false },
  'employer.jobs.publish': { flagReasons: [] },
  'employer.jobs.reopen': { closingAt: null },
};

/** Test resolver: `x-test-employer` names the caller. The real cookie resolver is part 2b. */
const principals: EmployerDeps['principals'] = {
  resolve: (headers) => {
    const id = headers['x-test-employer'];
    if (typeof id !== 'string') return Promise.resolve(null);
    const p: EmployerPrincipal = {
      employerUserId: id,
      audience: 'employer',
      csrfToken: CSRF,
      sessionRef: 's',
    };
    return Promise.resolve(p);
  },
};

describe.skipIf(DATABASE_URL === undefined)('T-965 employer API', () => {
  let tdb: TestDatabase;
  let app: FastifyInstance;
  const warnings: Record<string, unknown>[] = [];

  const call = async (
    who: keyof typeof people | null,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    payload?: unknown,
    csrf = true,
  ) => {
    const res = await app.inject({
      method,
      url,
      headers: {
        ...(who ? { 'x-test-employer': people[who] } : {}),
        ...(csrf ? { 'x-csrf-token': CSRF } : {}),
      },
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });
    return { status: res.statusCode, body: res.json<Record<string, unknown>>() };
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const admin = tdb.pool;
    await admin.query(
      `INSERT INTO employer_users (id, provider_sub, email) VALUES
        ($1, 's1', 'owner@a.test'), ($2, 's2', 'rec@a.test'), ($3, 's3', 'view@a.test'),
        ($4, 's4', 'other@b.test'), ($5, 's5', 'new@a.test')`,
      [people.owner, people.recruiter, people.viewer, people.other, people.invitee],
    );
    await admin.query(
      `INSERT INTO employer_orgs (id, name, created_by) VALUES ($1, 'A', $3), ($2, 'B', $4)`,
      [orgA, orgB, people.owner, people.other],
    );
    await admin.query(
      `INSERT INTO employer_memberships (org_id, employer_user_id, role) VALUES
        ($1, $3, 'owner'), ($1, $4, 'recruiter'), ($1, $5, 'viewer'), ($2, $6, 'owner')`,
      [orgA, orgB, people.owner, people.recruiter, people.viewer, people.other],
    );
    const db = await loginDatabase(tdb, 'employer');
    const deps: EmployerDeps = {
      principals,
      auth: {
        provider: new FakeProvider(),
        secrets: deriveEmployerSecrets('employer-auth-'.padEnd(32, 'x')),
        redirectUri: 'https://employers.autopilot.test/auth/callback',
        signIn: (input) => employerSignIn(db, input),
        now: () => Date.now(),
      },
      data: {
        withEmployerTx: (scope, fn) => withEmployerTx(db, scope, fn),
        ping: () => Promise.resolve(),
      },
      logger: { warn: (o) => warnings.push(o), error: (o) => warnings.push(o) },
      webOrigin: 'http://localhost:3100',
      trustProxyHops: 0,
      hsts: false,
      clientAssertionKeys: [],
      randomBytes: (n) => randomBytes(n),
      kv: new MemoryKv(),
      now: () => Date.now(),
    };
    app = await buildEmployerApp(deps);
  });

  afterAll(async () => {
    await app.close();
    await tdb.drop();
  });

  it('T-965 AC 3: another organisation answers 404 on every organisation route, like a random id', async () => {
    const memberRoutes = Object.values(employerRoutes).filter((c) => c.path.includes(':orgId'));
    expect(memberRoutes.length).toBeGreaterThanOrEqual(6);
    for (const c of memberRoutes) {
      for (const org of [orgB, randomUUID()]) {
        const url = c.path
          .replace(':orgId', org)
          .replace(':memberId', people.other)
          .replace(':invitationId', randomUUID())
          .replace(/:(claimId|jobId|versionId|affiliationId)/g, randomUUID());
        const body =
          BODIES[c.id] ??
          (c.method === 'PATCH'
            ? { role: 'viewer' }
            : c.id === 'employer.claims.create'
              ? { domain: 'x.example', method: 'dns' }
              : c.method === 'POST'
                ? { email: 'x@x.test', role: 'viewer' }
                : undefined);
        const res = await call('owner', c.method, url, body);
        expect(res.status, `${c.id} ${org === orgB ? 'B' : 'random'}`).toBe(404);
      }
    }
    // B's member through A's own path changes nothing.
    expect(
      (await call('owner', 'DELETE', `/v1/employer/orgs/${orgA}/members/${people.other}`)).status,
    ).toBe(404);
    const b = await tdb.pool.query('SELECT role FROM employer_memberships WHERE org_id = $1', [
      orgB,
    ]);
    expect(b.rows).toEqual([{ role: 'owner' }]);
  });

  it('T-965 D7: a recruiter or viewer gets 403 on owner routes, and reads members', async () => {
    for (const who of ['recruiter', 'viewer'] as const) {
      expect((await call(who, 'GET', `/v1/employer/orgs/${orgA}/members`)).status).toBe(200);
      expect((await call(who, 'GET', `/v1/employer/orgs/${orgA}/invitations`)).status).toBe(403);
      expect(
        (
          await call(who, 'PATCH', `/v1/employer/orgs/${orgA}/members/${people.viewer}`, {
            role: 'owner',
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await call(who, 'POST', `/v1/employer/orgs/${orgA}/invitations`, {
            email: 'x@a.test',
            role: 'owner',
          })
        ).status,
      ).toBe(403);
    }
  });

  it('T-965 AC 2: no principal is 401 on every signed-in route; an unsafe call without CSRF is 403', async () => {
    for (const c of Object.values(employerRoutes).filter((r) => r.auth.kind !== 'public')) {
      const url = c.path.replace(/:[a-zA-Z]+/g, randomUUID());
      expect((await call(null, c.method, url, 'body' in c ? {} : undefined)).status, c.id).toBe(
        401,
      );
    }
    expect((await call('owner', 'POST', '/v1/employer/orgs', { name: 'X' }, false)).status).toBe(
      403,
    );
  });

  it('T-965 D8: create, invite, accept once, change a role, keep the last owner, revoke', async () => {
    const created = await call('invitee', 'POST', '/v1/employer/orgs', { name: '  Newco  ' });
    expect(created.status).toBe(200);
    const newOrg = created.body['id'] as string;
    const mine = await call('invitee', 'GET', '/v1/employer/orgs');
    expect(mine.body['items']).toEqual([
      { id: newOrg, name: 'Newco', role: 'owner', verificationStatus: 'unverified' },
    ]);

    const invite = await call('owner', 'POST', `/v1/employer/orgs/${orgA}/invitations`, {
      email: 'New@A.test',
      role: 'recruiter',
    });
    expect(invite.status).toBe(200);
    const token = invite.body['token'] as string;
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // The second invitation to the same address is refused while the first is pending.
    expect(
      (
        await call('owner', 'POST', `/v1/employer/orgs/${orgA}/invitations`, {
          email: 'new@a.test',
          role: 'viewer',
        })
      ).status,
    ).toBe(409);
    // Someone else holding the token gets the same answer as an unknown token.
    expect((await call('other', 'POST', '/v1/employer/invitations/accept', { token })).status).toBe(
      404,
    );
    const accepted = await call('invitee', 'POST', '/v1/employer/invitations/accept', { token });
    expect(accepted).toEqual({ status: 200, body: { orgId: orgA } });
    expect(
      (await call('invitee', 'POST', '/v1/employer/invitations/accept', { token })).status,
    ).toBe(404);

    const members = await call('invitee', 'GET', `/v1/employer/orgs/${orgA}/members`);
    expect((members.body['items'] as { role: string }[]).map((m) => m.role).sort()).toEqual([
      'owner',
      'recruiter',
      'recruiter',
      'viewer',
    ]);
    expect(
      (
        await call('owner', 'PATCH', `/v1/employer/orgs/${orgA}/members/${people.invitee}`, {
          role: 'viewer',
        })
      ).status,
    ).toBe(200);
    // The only owner cannot demote or remove themselves.
    expect(
      (
        await call('owner', 'PATCH', `/v1/employer/orgs/${orgA}/members/${people.owner}`, {
          role: 'viewer',
        })
      ).status,
    ).toBe(409);
    expect(
      (await call('owner', 'DELETE', `/v1/employer/orgs/${orgA}/members/${people.owner}`)).status,
    ).toBe(409);

    const second = await call('owner', 'POST', `/v1/employer/orgs/${orgA}/invitations`, {
      email: 'later@a.test',
      role: 'viewer',
    });
    const pending = await call('owner', 'GET', `/v1/employer/orgs/${orgA}/invitations`);
    expect((pending.body['items'] as { id: string }[]).map((i) => i.id)).toEqual([
      second.body['id'],
    ]);
    expect(JSON.stringify(pending.body)).not.toContain('token');
    expect(
      (
        await call(
          'owner',
          'DELETE',
          `/v1/employer/orgs/${orgA}/invitations/${second.body['id'] as string}`,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await call(
          'owner',
          'DELETE',
          `/v1/employer/orgs/${orgA}/invitations/${second.body['id'] as string}`,
        )
      ).status,
    ).toBe(404);

    const audit = await tdb.pool.query<{ action: string }>(
      'SELECT action FROM employer_audit_events WHERE org_id = $1 ORDER BY created_at, id',
      [orgA],
    );
    expect(audit.rows.map((r) => r.action)).toEqual([
      'invitation.create',
      'invitation.accept',
      'member.role_viewer',
      'invitation.create',
      'invitation.revoke',
    ]);
  });

  it('T-965 (condition 7): a removed member is refused on the very next request', async () => {
    expect((await call('viewer', 'GET', `/v1/employer/orgs/${orgA}/members`)).status).toBe(200);
    expect(
      (await call('owner', 'DELETE', `/v1/employer/orgs/${orgA}/members/${people.viewer}`)).status,
    ).toBe(200);
    expect((await call('viewer', 'GET', `/v1/employer/orgs/${orgA}/members`)).status).toBe(404);
    // A disabled employer user is refused everywhere, organisation or not.
    await tdb.pool.query(`UPDATE employer_users SET status = 'disabled' WHERE id = $1`, [
      people.recruiter,
    ]);
    expect((await call('recruiter', 'GET', `/v1/employer/orgs/${orgA}/members`)).status).toBe(404);
    expect((await call('recruiter', 'GET', '/v1/employer/me')).status).toBe(401);
  });

  it('T-965 D8: re-inviting after an invitation expired revokes the old one and audits it', async () => {
    const url = `/v1/employer/orgs/${orgA}/invitations`;
    const first = await call('owner', 'POST', url, { email: 'expiring@a.test', role: 'viewer' });
    expect(first.status).toBe(200);
    const oldId = first.body['id'] as string;
    await tdb.pool.query(
      `UPDATE employer_invitations SET created_at = now() - interval '8 days',
              expires_at = now() - interval '1 day' WHERE id = $1`,
      [oldId],
    );
    const again = await call('owner', 'POST', url, { email: 'expiring@a.test', role: 'viewer' });
    expect(again.status).toBe(200);
    const audit = await tdb.pool.query<{ action: string; subject_id: string }>(
      `SELECT action, subject_id FROM employer_audit_events
        WHERE org_id = $1 AND subject_id = ANY($2) ORDER BY created_at, id`,
      [orgA, [oldId, again.body['id'] as string]],
    );
    expect(audit.rows).toEqual([
      { action: 'invitation.create', subject_id: oldId },
      { action: 'invitation.expire_revoke', subject_id: oldId },
      { action: 'invitation.create', subject_id: again.body['id'] },
    ]);
  });

  it("T-965 D12: strangers cannot spend an organisation's invitation budget; the 51st in a day is refused", async () => {
    const url = `/v1/employer/orgs/${orgA}/invitations`;
    const invite = (who: keyof typeof people | null, email: string, csrf = true) =>
      call(who, 'POST', url, { email, role: 'viewer' }, csrf);
    // Signed out and a non-member, past the daily number: each refused, none counted against A.
    for (let i = 0; i < 55; i += 1) {
      expect([401, 429]).toContain((await invite(null, `x${String(i)}@a.test`)).status);
      expect([404, 429]).toContain((await invite('other', `z${String(i)}@a.test`)).status);
    }
    // The owner's own request without CSRF is refused too (it counts against the owner alone).
    expect((await invite('owner', 'no-csrf@a.test', false)).status).toBe(403);
    expect((await invite('owner', 'budget-ok@a.test')).status).toBe(200);
    // Fill A's day to the cap directly; the owner's next invitation is refused in the transaction.
    const { rows } = await tdb.pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM employer_invitations
        WHERE org_id = $1 AND created_at > now() - interval '24 hours'`,
      [orgA],
    );
    const fill = 50 - (rows[0]?.n ?? 0);
    for (let i = 0; i < fill; i += 1)
      await tdb.pool.query(
        `INSERT INTO employer_invitations (org_id, email, role, token_hash, expires_at, invited_by)
         VALUES ($1, $2, 'viewer', $3, now() + interval '7 days', $4)`,
        [orgA, `fill${String(i)}@a.test`, randomBytes(32), people.owner],
      );
    const over = await invite('owner', 'one-too-many@a.test');
    expect(over.status).toBe(429);
    expect(over.body).toMatchObject({ error: { code: 'rate_limited' } });
  });

  it('T-965 D6: the employer process refuses a route table holding a candidate route', async () => {
    const { routes } = await import('@autopilot/contracts');
    const deps = {} as EmployerDeps;
    await expect(
      buildEmployerApp(deps, { routes: { ...employerRoutes, authMe: routes['auth.me'] } }),
    ).rejects.toThrow(/candidate route is never served/);
  });
});
