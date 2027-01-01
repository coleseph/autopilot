/**
 * T-966 part 3 (D6): the verified-organisation gate at the employer API, over a real database as the
 * deployed employer login. The gate is proved on a test-only route, and the registration rule keeps a later
 * route from skipping it. The real routes (T-968's publish and reopen; T-969's and T-977's to come)
 * prove the gate on themselves.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { defineContract, type RouteContract } from '@autopilot/contracts';
import { employerRoutes, REACHES_CANDIDATES_PATH } from '@autopilot/contracts/employer';
import { employerSignIn, withEmployerTx } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDatabase,
  type TestDatabase,
} from '@autopilot/db/testing';
import { MemoryKv } from '@autopilot/kv';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeProvider } from '../auth/fake-provider';
import { buildEmployerApp } from './app';
import { defineEmployerRoute, assertEmployerContract } from './routing';
import { deriveEmployerSecrets } from './session';
import type { EmployerDeps } from './types';

const CSRF = 'csrf-gate';
const owner = randomUUID();
const org = randomUUID();
const GATED = defineContract({
  id: 'employer.test.gated',
  method: 'POST',
  path: '/v1/employer/orgs/:orgId/fairs/:fairId',
  params: z.strictObject({ orgId: z.uuid(), fairId: z.uuid() }),
  response: z.object({ ok: z.literal(true) }),
  auth: { kind: 'org_member', audiences: ['employer'], roles: ['owner'] },
  requiresVerifiedOrg: true,
  requiresOrgKind: ['employer'],
});

/** The real routes that reach candidates; T-969 and T-977 add theirs. Closing a job takes it down, so it stays open. */
const GATED_ROUTES = ['employer.jobs.publish', 'employer.jobs.reopen'];

describe('T-966 registration rule', () => {
  const base = {
    id: 'employer.test.x',
    method: 'POST' as const,
    response: z.object({ ok: z.literal(true) }),
    auth: {
      kind: 'org_member',
      audiences: ['employer'],
      roles: ['owner'],
    } as RouteContract['auth'],
  };
  const org = (path: string, extra: Partial<RouteContract> = {}): RouteContract =>
    defineContract({ ...base, path, params: z.strictObject({ orgId: z.uuid() }), ...extra });

  it('T-966 AC 1: an organisation route that does not state requiresVerifiedOrg is refused, whatever its path', () => {
    for (const path of [
      '/v1/employer/orgs/:orgId/anything',
      '/v1/employer/orgs/:orgId/jobs/:jobId/reopen',
      '/v1/employer/orgs/:orgId/jobs/:jobId/search',
      '/v1/employer/orgs/:orgId/fairs/:fairId/booths',
    ]) {
      expect(() => {
        assertEmployerContract(org(path));
      }, path).toThrow(/states requiresVerifiedOrg/);
      expect(() => {
        assertEmployerContract(
          org(path, { requiresVerifiedOrg: true, requiresOrgKind: ['employer'] }),
        );
      }, path).not.toThrow();
    }
  });

  it('T-966 AC 1: false is refused on a path that publishes, reopens, receives, searches or invites candidates', () => {
    for (const path of [
      '/v1/employer/orgs/:orgId/jobs/:jobId/publish',
      '/v1/employer/orgs/:orgId/jobs/:jobId/reopen',
      '/v1/employer/orgs/:orgId/jobs/:jobId/applications',
      '/v1/employer/orgs/:orgId/jobs/:jobId/search',
      '/v1/employer/orgs/:orgId/candidates/:candidateId',
      '/v1/employer/orgs/:orgId/candidate-invites',
      '/v1/employer/orgs/:orgId/fairs/:fairId/booths',
    ])
      expect(() => {
        assertEmployerContract(org(path, { requiresVerifiedOrg: false }));
      }, path).toThrow(/requiresVerifiedOrg: true/);
  });

  it('T-836: a route that reaches candidates must state requiresOrgKind, and an empty list is refused', () => {
    const path = '/v1/employer/orgs/:orgId/jobs/:jobId/publish';
    expect(() => {
      assertEmployerContract(org(path, { requiresVerifiedOrg: true }));
    }).toThrow(/states requiresOrgKind/);
    expect(() => {
      assertEmployerContract(org(path, { requiresVerifiedOrg: true, requiresOrgKind: [] }));
    }).toThrow(/at least one kind/);
    expect(() => {
      assertEmployerContract(
        org('/v1/employer/orgs/:orgId/members', {
          requiresVerifiedOrg: false,
          requiresOrgKind: ['school'],
        }),
      );
    }).not.toThrow();
  });

  it('T-966 AC 1: the flag is for organisation routes, and every real employer contract states its choice', () => {
    const open = defineContract({
      ...base,
      path: '/v1/employer/orgs',
      auth: { kind: 'employer_authenticated', audiences: ['employer'] },
      requiresVerifiedOrg: true,
    });
    expect(() => {
      assertEmployerContract(open);
    }).toThrow(/organisation routes/);
    expect(REACHES_CANDIDATES_PATH.test('/v1/employer/orgs/:orgId/invitations')).toBe(false);
    for (const c of Object.values(employerRoutes)) {
      expect(() => {
        assertEmployerContract(c);
      }, c.id).not.toThrow();
      if (c.auth.kind === 'org_member')
        expect((c as RouteContract).requiresVerifiedOrg, c.id).toBe(GATED_ROUTES.includes(c.id));
    }
  });
});

describe.skipIf(DATABASE_URL === undefined)('T-966 verified-organisation gate at the API', () => {
  let tdb: TestDatabase;
  let app: FastifyInstance;

  const call = async (method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>) => {
    const res = await app.inject({
      method,
      url,
      headers: { 'x-test-employer': owner, 'x-csrf-token': CSRF },
      ...(payload === undefined ? {} : { payload }),
    });
    return { status: res.statusCode, body: res.json<{ error?: { code: string } }>() };
  };
  const setStatus = (s: string) =>
    tdb.pool.query('UPDATE employer_orgs SET verification_status = $2 WHERE id = $1', [org, s]);
  const gated = () => call('POST', `/v1/employer/orgs/${org}/fairs/${randomUUID()}`, {});

  beforeAll(async () => {
    tdb = await createTestDatabase();
    await tdb.pool.query(
      `INSERT INTO employer_users (id, provider_sub, email) VALUES ($1, 's1', 'owner@gate.test')`,
      [owner],
    );
    await tdb.pool.query(`INSERT INTO employer_orgs (id, name, created_by) VALUES ($1, 'G', $2)`, [
      org,
      owner,
    ]);
    await tdb.pool.query(
      `INSERT INTO employer_memberships (org_id, employer_user_id, role) VALUES ($1, $2, 'owner')`,
      [org, owner],
    );
    const db = await loginDatabase(tdb, 'employer');
    const deps: EmployerDeps = {
      principals: {
        resolve: (headers) =>
          Promise.resolve(
            typeof headers['x-test-employer'] === 'string'
              ? {
                  employerUserId: headers['x-test-employer'],
                  audience: 'employer' as const,
                  csrfToken: CSRF,
                  sessionRef: 's',
                }
              : null,
          ),
      },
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
      logger: { warn: () => undefined, error: () => undefined },
      webOrigin: 'http://localhost:3100',
      trustProxyHops: 0,
      hsts: false,
      clientAssertionKeys: [],
      randomBytes: (n) => randomBytes(n),
      kv: new MemoryKv(),
      now: () => Date.now(),
    };
    app = await buildEmployerApp(deps, {
      routes: { ...employerRoutes, [GATED.id]: GATED },
      handlers: {
        [GATED.id]: (a, d) => {
          defineEmployerRoute(a, d, GATED, {
            handler: () => Promise.resolve({ ok: true as const }),
          });
        },
      },
    });
  });
  afterAll(async () => {
    await app.close();
    await tdb.drop();
  });

  it('T-966 AC 1: an unverified, pending, rejected or lapsed organisation gets 403 org_unverified on a gated route, a verified one passes', async () => {
    for (const s of ['unverified', 'pending', 'rejected', 'lapsed']) {
      await setStatus(s);
      const r = await gated();
      expect([s, r.status, r.body.error?.code]).toEqual([s, 403, 'org_unverified']);
    }
    await setStatus('verified');
    expect((await gated()).status).toBe(200);
  });

  it('T-966 AC 4: a lapse the verifier committed refuses the very next request (read live, never cached)', async () => {
    await setStatus('verified');
    expect((await gated()).status).toBe(200);
    await setStatus('lapsed');
    expect((await gated()).status).toBe(403);
    await setStatus('verified');
    expect((await gated()).status).toBe(200);
  });

  it('T-836: a verified school or student organisation gets 403 on the real publish and reopen routes, and says nothing about why', async () => {
    await setStatus('verified');
    const job = randomUUID();
    const calls = [
      () => call('POST', `/v1/employer/orgs/${org}/jobs/${job}/publish`, { flagReasons: [] }),
      () =>
        call('POST', `/v1/employer/orgs/${org}/jobs/${job}/reopen`, {
          closingAt: '2027-03-01T00:00:00.000Z',
        }),
    ];
    for (const kind of ['school', 'student_org', 'employer']) {
      await tdb.pool.query('UPDATE employer_orgs SET kind = $2 WHERE id = $1', [org, kind]);
      for (const send of calls) {
        const r = await send();
        // An employer gets past the kind check and the verified check to the handler, which finds no such job (404);
        // a school or student organisation is refused at the gate, before the handler reads anything (403).
        expect([kind, r.status]).toEqual([kind, kind === 'employer' ? 404 : 403]);
        expect(r.body.error?.code).toBe(kind === 'employer' ? 'not_found' : 'forbidden');
      }
    }
  });

  it('T-966 AC 1: an unverified organisation still lists and invites its own team members (D6)', async () => {
    await setStatus('unverified');
    expect((await call('GET', `/v1/employer/orgs/${org}/members`)).status).toBe(200);
    const inv = await call('POST', `/v1/employer/orgs/${org}/invitations`, {
      email: 'mate@gate.test',
      role: 'viewer',
    });
    expect(inv.status).toBe(200);
  });
});
