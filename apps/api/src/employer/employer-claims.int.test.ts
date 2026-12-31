/**
 * T-966 part 3b (AC 5), over a real database as the deployed employer login: an owner files a claim
 * and gets the token once, sees what is missing, asks for a re-check and withdraws it. Only the
 * owner may; the token is stored as a hash; the limits of D11 hold.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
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
import type { EmployerDeps } from './types';

const CSRF = 'csrf-claims';
let owner = randomUUID();
let recruiter = randomUUID();
let org = randomUUID();
let otherOrg = randomUUID();

interface Body {
  id: string;
  domain: string;
  token: string;
  instructions: { where: string; value: string };
  items: { domain: string; status: string; flags: string[] }[];
}

describe.skipIf(DATABASE_URL === undefined)('T-966 domain claims at the API', () => {
  let tdb: TestDatabase;
  let app: FastifyInstance;

  const call = async (
    as: string,
    method: 'GET' | 'POST' | 'DELETE',
    url: string,
    payload?: Record<string, unknown>,
  ) => {
    const res = await app.inject({
      method,
      url,
      headers: { 'x-test-employer': as, 'x-csrf-token': CSRF },
      ...(payload === undefined ? {} : { payload }),
    });
    return { status: res.statusCode, body: res.json<Body>() };
  };
  let base = '';
  const file = (domain: string, method: 'dns' | 'file' = 'dns') =>
    call(owner, 'POST', base, { domain, method });
  const row = async (id: string) =>
    (
      await tdb.pool.query<{ token_hash: Buffer; last_checked_at: Date | null }>(
        'SELECT * FROM employer_domain_claims WHERE id = $1',
        [id],
      )
    ).rows[0];
  const orgStatus = async () =>
    (
      await tdb.pool.query<{ s: string }>(
        'SELECT verification_status AS s FROM employer_orgs WHERE id = $1',
        [org],
      )
    ).rows[0]?.s;
  // The audit trail is append-only, so every test starts from a fresh owner and organisation.
  const reset = async () => {
    [owner, recruiter, org, otherOrg] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    base = `/v1/employer/orgs/${org}/claims`;
    for (const [id, sub] of [
      [owner, 'o'],
      [recruiter, 'r'],
    ] as const)
      await tdb.pool.query(
        'INSERT INTO employer_users (id, provider_sub, email) VALUES ($1, $2, $3)',
        [id, `${sub}${id}`, `${sub}${id}@claims.test`],
      );
    for (const id of [org, otherOrg])
      await tdb.pool.query(
        "INSERT INTO employer_orgs (id, name, created_by) VALUES ($1, 'C', $2)",
        [id, owner],
      );
    await tdb.pool.query(
      "INSERT INTO employer_memberships (org_id, employer_user_id, role) VALUES ($1, $2, 'owner'), ($1, $3, 'recruiter'), ($4, $2, 'owner')",
      [org, owner, recruiter, otherOrg],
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

  it('T-966 AC 5: an owner files a claim and gets the token once; only its hash is stored, and the list never shows it', async () => {
    await reset();
    const made = await file('www.Acme.com');
    expect(made.status).toBe(200);
    const token = made.body.token;
    expect(token).toMatch(/^[A-Z2-7]{52}$/);
    expect(made.body).toMatchObject({
      domain: 'acme.com',
      method: 'dns',
      instructions: {
        where: 'TXT record at _autopilot-verify.acme.com',
        value: `autopilot-verify=${token}`,
      },
    });
    const stored = await row(made.body.id);
    expect(stored?.token_hash.toString('hex')).toBe(
      createHash('sha256').update(token).digest('hex'),
    );
    expect(await orgStatus()).toBe('pending');
    const list = await call(owner, 'GET', base);
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(1);
    expect(JSON.stringify(list.body)).not.toContain(token);
    expect(list.body.items[0]).toMatchObject({
      domain: 'acme.com',
      status: 'pending',
      flags: [],
    });
    const file2 = await file('acme.org', 'file');
    expect(file2.body.instructions.where).toBe('https://acme.org/.well-known/autopilot-verify.txt');
  });

  it('T-966 AC 5: an address, an email or a subdomain names its registrable domain; an IP, a public suffix or junk is refused', async () => {
    await reset();
    for (const [typed, domain] of [
      ['https://careers.acme.com/jobs?x=1', 'acme.com'],
      ['jo@mail.acme.co.uk', 'acme.co.uk'],
    ] as const) {
      const r = await file(typed);
      expect([typed, r.body.domain]).toEqual([typed, domain]);
      await call(owner, 'DELETE', `${base}/${r.body.id}`);
    }
    for (const bad of ['10.0.0.1', 'co.uk', 'github.io', 'not a domain', 'localhost'])
      expect([bad, (await file(bad)).status]).toEqual([bad, 400]);
  });

  it('T-966 D11: one live claim per domain, at most three open claims, ten claims a day for one person', async () => {
    await reset();
    expect((await file('one.example')).status).toBe(200);
    expect((await file('one.example', 'file')).status).toBe(409);
    expect((await file('two.example')).status).toBe(200);
    expect((await file('three.example')).status).toBe(200);
    expect((await file('four.example')).status).toBe(409);
    await reset();
    await tdb.pool.query(
      `INSERT INTO employer_audit_events (org_id, employer_user_id, action, subject_kind, subject_id, trace_id)
       SELECT $1, $2, 'verification.claim_created', 'domain_claim', g::text, 't' FROM generate_series(1, 10) g`,
      [org, owner],
    );
    expect((await file('late.example')).status).toBe(429);
  });

  it('T-966 AC 5: a domain with an open dispute takes no new claim, and the answer does not say who holds it', async () => {
    await reset();
    const holder = randomUUID();
    await tdb.pool.query("INSERT INTO employer_orgs (id, name, created_by) VALUES ($1, 'H', $2)", [
      holder,
      owner,
    ]);
    await tdb.pool.query(
      "INSERT INTO employer_verification_disputes (domain, holder_org_id, claimant_org_id) VALUES ('held.example', $1, $2)",
      [holder, otherOrg],
    );
    const refused = await file('held.example');
    expect(refused.status).toBe(409);
    expect(JSON.stringify(refused.body)).not.toContain(holder);
    expect((await file('free.example')).status).toBe(200);
  });

  it('T-966 AC 5: two re-checks in a row get 429 on the second, though the first cleared the last check', async () => {
    await reset();
    const id = (await file('twice.example')).body.id;
    expect((await call(owner, 'POST', `${base}/${id}/check`)).status).toBe(200);
    expect((await call(owner, 'POST', `${base}/${id}/check`)).status).toBe(429);
    const audits = await tdb.pool.query(
      "SELECT 1 FROM employer_audit_events WHERE action = 'verification.check_requested' AND subject_id = $1",
      [id],
    );
    expect(audits.rowCount).toBe(1);
  });

  it('T-966 AC 5: a migrator-owned function with no employer settings sees no claim, no employer audit row and no dispute', async () => {
    await reset();
    await file('seen.example');
    const other = randomUUID();
    await tdb.pool.query("INSERT INTO employer_orgs (id, name, created_by) VALUES ($1, 'H', $2)", [
      other,
      owner,
    ]);
    await tdb.pool.query(
      "INSERT INTO employer_verification_disputes (domain, holder_org_id, claimant_org_id) VALUES ('seen2.example', $1, $2)",
      [other, org],
    );
    const client = await tdb.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE autopilot_migrator');
      const claims = await client.query('SELECT 1 FROM employer_domain_claims');
      const audits = await client.query('SELECT 1 FROM employer_audit_events');
      const disputes = await client.query('SELECT domain FROM employer_verification_disputes');
      expect([claims.rowCount, audits.rowCount, disputes.rowCount]).toEqual([0, 0, 0]);
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  });

  it('T-966 AC 5: a re-check clears the last check so the verifier takes it next, at most once a minute, and only while it can pass', async () => {
    await reset();
    const id = (await file('check.example')).body.id;
    await tdb.pool.query(
      "UPDATE employer_domain_claims SET last_checked_at = now() - interval '5 minutes' WHERE id = $1",
      [id],
    );
    expect((await call(owner, 'POST', `${base}/${id}/check`)).status).toBe(200);
    expect((await row(id))?.last_checked_at).toBeNull();
    await tdb.pool.query(
      'UPDATE employer_domain_claims SET last_checked_at = now() WHERE id = $1',
      [id],
    );
    expect((await call(owner, 'POST', `${base}/${id}/check`)).status).toBe(429);
    await tdb.pool.query("UPDATE employer_domain_claims SET status = 'disputed' WHERE id = $1", [
      id,
    ]);
    expect((await call(owner, 'POST', `${base}/${id}/check`)).status).toBe(409);
    expect((await call(owner, 'POST', `${base}/${randomUUID()}/check`)).status).toBe(404);
    const audits = await tdb.pool.query(
      "SELECT action FROM employer_audit_events WHERE action = 'verification.check_requested' AND subject_id = $1",
      [id],
    );
    expect(audits.rowCount).toBe(1);
  });

  it('T-966 AC 5: an owner withdraws a claim, and the organisation falls back to unverified when none is open; a verified claim is not theirs to end', async () => {
    await reset();
    const a = (await file('keep.example')).body.id;
    const b = (await file('drop.example')).body.id;
    expect((await call(owner, 'DELETE', `${base}/${b}`)).status).toBe(200);
    expect(await orgStatus()).toBe('pending');
    expect((await call(owner, 'DELETE', `${base}/${a}`)).status).toBe(200);
    expect(await orgStatus()).toBe('unverified');
    expect((await call(owner, 'DELETE', `${base}/${a}`)).status).toBe(404);
    const v = (await file('real.example')).body.id;
    await tdb.pool.query(
      "UPDATE employer_domain_claims SET status = 'verified', verified_at = now() WHERE id = $1",
      [v],
    );
    expect((await call(owner, 'DELETE', `${base}/${v}`)).status).toBe(409);
    expect(await row(v)).toBeDefined();
  });

  it('T-966 AC 5: only an owner of the organisation may, and one organisation never reaches the claims of another', async () => {
    await reset();
    const id = (await file('mine.example')).body.id;
    for (const [m, url] of [
      ['GET', base],
      ['POST', base],
      ['POST', `${base}/${id}/check`],
      ['DELETE', `${base}/${id}`],
    ] as const)
      expect([
        m,
        url,
        (
          await call(
            recruiter,
            m,
            url,
            m === 'POST' && url === base ? { domain: 'x.example', method: 'dns' } : undefined,
          )
        ).status,
      ]).toEqual([m, url, 403]);
    const other = `/v1/employer/orgs/${otherOrg}/claims`;
    expect((await call(owner, 'GET', other)).body.items).toEqual([]);
    expect((await call(owner, 'POST', `${other}/${id}/check`)).status).toBe(404);
    expect((await call(owner, 'DELETE', `${other}/${id}`)).status).toBe(404);
  });
});
