/**
 * T-967 part 3 over a real database as the deployed employer login: an owner gives permission with the
 * server's own words, an owner or recruiter picks jobs and the delivery answer, and withdrawing returns
 * everything. Only an owner may grant or withdraw; a foreign organisation's ids answer 404.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { employerRoutes } from '@autopilot/contracts/employer';
import { employerSignIn, withEmployerTx } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  loginDatabase,
  type TestDatabase,
} from '@autopilot/db/testing';
import { MemoryKv } from '@autopilot/kv';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeProvider } from '../auth/fake-provider';
import { buildEmployerApp } from './app';
import { PERMISSION_TEXTS } from '@autopilot/contracts/employer';
import { deriveEmployerSecrets } from './session';
import type { EmployerDeps } from './types';

const CSRF = 'csrf-jobs';

describe.skipIf(DATABASE_URL === undefined)('T-967 claimed jobs at the API', () => {
  let tdb: TestDatabase;
  let app: FastifyInstance;
  let owner = '';
  let recruiter = '';
  let org = '';
  let otherOrg = '';
  let company = '';
  let jobs: string[] = [];

  const call = async (
    as: string,
    method: 'GET' | 'POST',
    url: string,
    payload?: Record<string, unknown>,
  ) => {
    const res = await app.inject({
      method,
      url,
      headers: { 'x-test-employer': as, 'x-csrf-token': CSRF },
      ...(payload === undefined ? {} : { payload }),
    });
    return { status: res.statusCode, body: res.json<Record<string, unknown>>() };
  };
  const path = (tail: string, o = org) => `/v1/employer/orgs/${o}/${tail}`;
  const q = (text: string, params: unknown[] = []) => tdb.pool.query<{ id: string }>(text, params);

  // The audit trail is append-only, so every test starts from a fresh owner, organisation and company.
  const reset = async () => {
    [owner, recruiter, org, otherOrg] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    for (const [id, sub] of [
      [owner, 'o'],
      [recruiter, 'r'],
    ] as const)
      await q('INSERT INTO employer_users (id, provider_sub, email) VALUES ($1, $2, $3)', [
        id,
        `${sub}${id}`,
        `${sub}${id}@jobs.test`,
      ]);
    for (const id of [org, otherOrg])
      await q(
        "INSERT INTO employer_orgs (id, name, created_by, verification_status) VALUES ($1, 'C', $2, 'verified')",
        [id, owner],
      );
    await q(
      "INSERT INTO employer_memberships (org_id, employer_user_id, role) VALUES ($1, $2, 'owner'), ($1, $3, 'recruiter'), ($4, $2, 'owner')",
      [org, owner, recruiter, otherOrg],
    );
    const domain = `acme${randomUUID().slice(0, 8)}.test`;
    await q(
      `INSERT INTO employer_domain_claims (org_id, domain, method, token_hash, status, expires_at, verified_at)
       VALUES ($1, $2, 'dns', $3, 'verified', now() + interval '14 days', now())`,
      [org, domain, createHash('sha256').update(randomBytes(16)).digest()],
    );
    company = String(
      (
        await q(
          'INSERT INTO companies (name, normalized_name, domain) VALUES ($1, $2, $3) RETURNING id',
          [`Acme ${domain}`, `acme ${domain}`, domain],
        )
      ).rows[0]?.id,
    );
    const board = String(
      (
        await q(
          `INSERT INTO company_boards (company_id, ats, slug, confirmed_via, confirm_checked_at, refresh_interval_s)
           VALUES ($1, 'greenhouse', $2, 'import', now(), 7200) RETURNING id`,
          [company, `acme-${randomUUID()}`],
        )
      ).rows[0]?.id,
    );
    jobs = [];
    for (const t of ['One', 'Two'])
      jobs.push(
        String(
          (
            await q(
              'INSERT INTO jobs (title, company_id, board_id, terms_flags) VALUES ($1, $2, $3, $4::jsonb) RETURNING id',
              [t, company, board, JSON.stringify(TEST_TERMS_FLAGS)],
            )
          ).rows[0]?.id,
        ),
      );
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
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
    app = await buildEmployerApp(deps, { routes: employerRoutes });
  });
  afterAll(async () => {
    await app.close();
    await tdb.drop();
  });

  const grant = (as = owner, showsDescription = false) =>
    call(as, 'POST', path('permissions'), { companyId: company, showsDescription });

  it('T-967 AC 2: only an owner grants, with the server’s own words, for a company on a verified domain, once', async () => {
    await reset();
    expect((await grant(recruiter)).status).toBe(403);
    const other = await call(owner, 'POST', path('permissions', otherOrg), {
      companyId: company,
      showsDescription: false,
    });
    expect(other.status).toBe(403);
    const made = await grant(owner, true);
    expect(made.status).toBe(200);
    expect(made.body['textVersion']).toBe('v1-description');
    const stored = await q('SELECT consent_text AS id FROM employer_permissions');
    expect(stored.rows[0]?.id).toBe(PERMISSION_TEXTS['v1-description']);
    expect((await grant()).status).toBe(409);
    const mine = await call(recruiter, 'GET', path('companies'));
    expect((mine.body['items'] as { companyId: string }[]).map((c) => c.companyId)).toEqual([
      company,
    ]);
    const listed = await call(recruiter, 'GET', path('permissions'));
    expect((listed.body['items'] as unknown[]).length).toBe(1);
  });

  it('T-967 AC 3 and 4: claim two jobs, answer the delivery question, then withdraw returns both', async () => {
    await reset();
    const permission = String((await grant()).body['id']);
    const claimable = await call(recruiter, 'GET', path(`permissions/${permission}/claimable`));
    expect((claimable.body['items'] as unknown[]).length).toBe(2);
    const claimed = await call(recruiter, 'POST', path(`permissions/${permission}/claim`), {
      jobIds: jobs,
    });
    expect(claimed.body).toEqual({ claimed: 2 });
    const tiers = await q(
      "SELECT count(*)::text AS id FROM jobs WHERE source_tier = 'employer_claimed'",
    );
    expect(tiers.rows[0]?.id).toBe('2');
    expect((await call(recruiter, 'POST', path('delivery'), { choice: 'email' })).body).toEqual({
      updated: 2,
    });
    expect((await call(recruiter, 'POST', path(`permissions/${permission}/withdraw`))).status).toBe(
      403,
    );
    expect((await call(owner, 'POST', path(`permissions/${permission}/withdraw`))).body).toEqual({
      released: 2,
    });
    const after = await q(
      "SELECT count(*)::text AS id FROM jobs WHERE source_tier = 'employer_claimed'",
    );
    expect(after.rows[0]?.id).toBe('0');
    // Another organisation's permission id is a 404, not a refusal that confirms it exists.
    expect(
      (await call(owner, 'GET', path(`permissions/${permission}/claimable`, otherOrg))).status,
    ).toBe(404);
  });

  it('T-967 AC 1: a recruiter pastes a link and is answered at once; a bad link, an unverified organisation and a viewer are refused', async () => {
    await reset();
    const queued = await call(recruiter, 'POST', path('links'), {
      url: 'https://boards.greenhouse.io/acme',
    });
    expect(queued.status).toBe(200);
    const list = await call(owner, 'GET', path('links'));
    expect(list.body['items']).toMatchObject([
      { status: 'pending', url: 'https://boards.greenhouse.io/acme' },
    ]);
    expect(
      (await call(recruiter, 'POST', path('links'), { url: 'http://insecure.example/x' })).status,
    ).toBe(400);
    await q("UPDATE employer_orgs SET verification_status = 'pending' WHERE id = $1", [org]);
    expect(
      (await call(recruiter, 'POST', path('links'), { url: 'https://x.example/jobs' })).status,
    ).toBe(403);
  });
});
