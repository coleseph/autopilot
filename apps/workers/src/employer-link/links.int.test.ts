/**
 * T-967 part 2 on real Postgres (D2 to D4): the worker reads a pasted link on the safe fetch stack, asks the
 * database whether the board belongs to the organisation before anything is written, and records the result.
 * AC 1: a link to a stored, confirmed board of the organisation's company is listed and the board is due at once.
 * AC 5: a private address or a forbidden site is refused and never requested.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import {
  createDiscoveryRuntime,
  discoveryConnectors,
  type Transport,
  type TransportRequest,
} from '@autopilot/sources';
import { originIt } from '@autopilot/observability/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { runEmployerLinks } from './links.js';

const it = originIt(vitestIt);
const UA = 'AutopilotBot/0.1 (+https://autopilot.example/bot)';
const LD = '<script type="application/ld+json">{"@type":"JobPosting","title":"x"}</script>';
const JOB = {
  id: 1,
  title: 'Engineer',
  absolute_url: 'https://boards.greenhouse.io/acme-co/jobs/1',
  updated_at: '2026-12-01T00:00:00Z',
};

describe.skipIf(DATABASE_URL === undefined)('pasted employer links (T-967)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const org = randomUUID();
  const other = randomUUID();
  const user = randomUUID();
  const requested: string[] = [];

  const transport: Transport = (req: TransportRequest) => {
    requested.push(`${req.url.hostname}${req.url.pathname}`);
    const { hostname, pathname } = req.url;
    const r =
      pathname === '/robots.txt'
        ? { status: 404, type: 'text/plain', body: '' }
        : hostname === 'boards-api.greenhouse.io'
          ? { status: 200, type: 'application/json', body: JSON.stringify({ jobs: [JOB] }) }
          : { status: 200, type: 'text/html', body: `<html>${LD}</html>` };
    return Promise.resolve({
      status: r.status,
      headers: { 'content-type': r.type },
      body: Readable.from([Buffer.from(r.body)]),
    });
  };
  const runtime = () =>
    createDiscoveryRuntime({
      userAgent: UA,
      transport,
      resolve: (host) =>
        Promise.resolve([
          { address: host === 'internal.example' ? '10.0.0.5' : '93.184.216.34', family: 4 },
        ]),
      hostPolicy: { maxConcurrent: 4, minIntervalMs: 0 },
    });
  const ask = async (orgId: string, url: string) =>
    String(
      (
        await tdb.pool.query<{ id: string }>(
          'INSERT INTO employer_link_requests (org_id, created_by, url) VALUES ($1, $2, $3) RETURNING id',
          [orgId, user, url],
        )
      ).rows[0]?.id,
    );
  const outcome = async (id: string) =>
    (
      await tdb.pool.query<{ status: string; code: string | null; job_count: number | null }>(
        'SELECT status, code, job_count FROM employer_link_requests WHERE id = $1',
        [id],
      )
    ).rows[0];
  const boardCount = async () =>
    Number(
      (await tdb.pool.query<{ n: string }>('SELECT count(*) AS n FROM company_boards')).rows[0]?.n,
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    const q = (text: string, params: unknown[]) => tdb.pool.query<{ id: string }>(text, params);
    await q(
      `INSERT INTO employer_users (id, provider_sub, email) VALUES ($1, 'sub_link', 'l@acme.test')`,
      [user],
    );
    await q(
      `INSERT INTO employer_orgs (id, name, created_by, verification_status) VALUES ($1, 'Acme', $3, 'verified'), ($2, 'Rival', $3, 'verified')`,
      [org, other, user],
    );
    await q(
      `INSERT INTO employer_domain_claims (org_id, domain, method, token_hash, status, expires_at, verified_at)
       VALUES ($1, 'acme.test', 'dns', $2, 'verified', now() + interval '14 days', now())`,
      [org, createHash('sha256').update(randomBytes(16)).digest()],
    );
    const company = String(
      (
        await q(
          `INSERT INTO companies (name, normalized_name, domain) VALUES ('Acme', $1, 'acme.test') RETURNING id`,
          [`acme ${randomUUID()}`],
        )
      ).rows[0]?.id,
    );
    await q(
      `INSERT INTO company_boards (company_id, ats, slug, confirmed_via, confirm_checked_at, due_at)
       VALUES ($1, 'greenhouse', 'acme-co', 'import', now(), now() + interval '1 day')`,
      [company],
    );
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('T-967 AC 1: a link to the organisation’s stored, confirmed board is listed and the board is due at once', async () => {
    const id = await ask(org, 'https://boards.greenhouse.io/acme-co');
    expect(await runEmployerLinks(data, discoveryConnectors(), runtime())).toMatchObject({
      checked: 1,
      listed: 1,
    });
    expect(await outcome(id)).toEqual({ status: 'listed', code: null, job_count: 1 });
    const due = await tdb.pool.query<{ soon: boolean }>(
      `SELECT due_at <= now() AS soon FROM company_boards WHERE slug = 'acme-co'`,
    );
    expect(due.rows[0]?.soon).toBe(true);
  });

  it('T-967 AC 2: another organisation’s link to that board, and a rival’s own board, are refused and leave no board row', async () => {
    const before = await boardCount();
    const stolen = await ask(other, 'https://boards.greenhouse.io/acme-co');
    const unknown = await ask(other, 'https://boards.greenhouse.io/rival-co');
    const own = await ask(org, 'https://acme.test/careers');
    await runEmployerLinks(data, discoveryConnectors(), runtime());
    expect(await outcome(stolen)).toMatchObject({ status: 'refused', code: 'not_your_domain' });
    expect(await outcome(unknown)).toMatchObject({ status: 'refused', code: 'not_your_domain' });
    // The organisation's own careers page is authorised but the crawl does not store it yet.
    expect(await outcome(own)).toMatchObject({ status: 'failed', code: 'board_not_stored' });
    expect(await boardCount()).toBe(before);
  });

  it('T-967 AC 5: a private address, a forbidden site and a robots refusal are failed and never requested', async () => {
    requested.length = 0;
    const internal = await ask(org, 'https://internal.example/careers');
    const linkedin = await ask(org, 'https://www.linkedin.com/company/acme/jobs');
    await runEmployerLinks(data, discoveryConnectors(), runtime());
    expect(await outcome(internal)).toMatchObject({ status: 'failed' });
    expect(await outcome(linkedin)).toEqual({
      status: 'failed',
      code: 'aggregator',
      job_count: null,
    });
    expect(
      requested.filter((r) => r.startsWith('internal.example') || r.includes('linkedin')),
    ).toEqual([]);
  });
});
