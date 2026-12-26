/**
 * T-966 test 6 (AC 4) through the whole pass: a claim is verified, then three failed re-checks a day
 * apart lapse it and its organisation, a pass restores it, and a changed registrant lapses it at
 * once. The network is a fake resolver and a fake RDAP fetcher; the database is real.
 */
import { createHash, randomUUID } from 'node:crypto';
import { controlValue } from '@autopilot/core';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from '@autopilot/db/testing';
import type { FetchResult } from '@autopilot/sources';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runVerifier, type VerifierDeps } from './run.js';

const TOKEN = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const HASH = createHash('sha256').update(TOKEN).digest();
const UA = 'AutopilotBot/1.0 (+https://autopilot.example/bot)';

const rdapBody = (registrant: string, created: string): FetchResult => ({
  status: 200,
  url: 'https://rdap.verisign.com/com/v1/domain/x',
  notModified: false,
  headers: {},
  redirects: [],
  body: Buffer.from(
    JSON.stringify({
      objectClassName: 'domain',
      events: [{ eventAction: 'registration', eventDate: created }],
      entities: [
        { roles: ['registrant'], vcardArray: ['vcard', [['fn', {}, 'text', registrant]]] },
      ],
    }),
  ),
});

describe.skipIf(DATABASE_URL === undefined)('T-966 verifier pass (database)', () => {
  let db: TestDatabase;
  const user = randomUUID();
  const orgA = randomUUID();
  const orgB = randomUUID();
  let published: string[] = [];
  let registrant = 'Acme Inc';
  let created = '2015-01-01T00:00:00Z';
  let known: string[] = [];

  beforeAll(async () => {
    db = await createTestDatabase();
  });
  afterAll(async () => {
    await db.drop();
  });
  beforeEach(async () => {
    published = [controlValue(TOKEN)];
    registrant = 'Acme Inc';
    created = '2015-01-01T00:00:00Z';
    known = [];
    await db.pool.query(
      'TRUNCATE employer_domain_claims, employer_memberships, employer_orgs, employer_users CASCADE',
    );
    await db.pool.query(
      `INSERT INTO employer_users (id, provider_sub, email) VALUES ($1, $2, 'a@acme.example')`,
      [user, `sub-${user}`],
    );
    await db.pool.query(
      `INSERT INTO employer_orgs (id, name, created_by) VALUES ($1, 'Acme', $3), ($2, 'Other', $3)`,
      [orgA, orgB, user],
    );
  });

  const deps = (): VerifierDeps => ({
    transaction: async (fn) => {
      const c = await db.pool.connect();
      try {
        await c.query('BEGIN');
        const out = await fn(c);
        await c.query('COMMIT');
        return out;
      } catch (e) {
        await c.query('ROLLBACK');
        throw e;
      } finally {
        c.release();
      }
    },
    txt: () => Promise.resolve(published),
    fetch: { userAgent: UA },
    rdapFetcher: () => Promise.resolve(rdapBody(registrant, created)),
    knownDomains: () => Promise.resolve(known),
    traceId: 'trace:t966-pass',
    now: () => new Date('2026-12-26T00:00:00Z'),
  });
  const claim = async (
    org: string,
    domain: string,
    evidence: object = { workEmail: true, business: true },
  ) =>
    (
      await db.pool.query<{ id: string }>(
        `INSERT INTO employer_domain_claims (org_id, domain, method, token_hash, expires_at, evidence)
         VALUES ($1, $2, 'dns', $3, now() + interval '14 days', $4) RETURNING id`,
        [org, domain, HASH, JSON.stringify(evidence)],
      )
    ).rows[0]?.id as string;
  const state = async (id: string) =>
    (
      await db.pool.query<{ status: string; fail_count: number; org: string; flags: string[] }>(
        `SELECT c.status, c.fail_count, c.flags, o.verification_status AS org
           FROM employer_domain_claims c JOIN employer_orgs o ON o.id = c.org_id WHERE c.id = $1`,
        [id],
      )
    ).rows[0];
  const nextDay = (id: string) =>
    db.pool.query(
      "UPDATE employer_domain_claims SET last_checked_at = now() - interval '25 hours' WHERE id = $1",
      [id],
    );

  it('verifies a claim with all three proofs and no flag, and marks the organisation', async () => {
    const id = await claim(orgA, 'acme.com');
    const sum = await runVerifier(deps());
    expect(sum).toMatchObject({ checked: 1, verified: 1 });
    expect(await state(id)).toMatchObject({ status: 'verified', org: 'verified', flags: [] });
  });

  it('puts a young domain, a missing work e-mail or a look-alike in review, never verified', async () => {
    created = '2026-12-01T00:00:00Z';
    const id = await claim(orgA, 'acme.com');
    await runVerifier(deps());
    expect(await state(id)).toMatchObject({
      status: 'review',
      org: 'unverified',
      flags: ['new_domain'],
    });
    created = '2015-01-01T00:00:00Z';
    known = ['acme.com'];
    const other = await claim(orgB, 'acmee.com', { workEmail: false, business: true });
    await runVerifier(deps());
    expect(await state(other)).toMatchObject({ status: 'review', org: 'unverified' });
    expect((await state(other))?.flags).toContain('look_alike');
  });

  it('a claim with no proof stays pending and is checked again tomorrow', async () => {
    published = [];
    const id = await claim(orgA, 'acme.com');
    await runVerifier(deps());
    expect((await state(id))?.status).toBe('pending');
    expect(await runVerifier(deps())).toMatchObject({ checked: 0 });
    await nextDay(id);
    expect(await runVerifier(deps())).toMatchObject({ checked: 1 });
  });

  it('a domain another organisation already verified becomes a dispute', async () => {
    const a = await claim(orgA, 'acme.com');
    await runVerifier(deps());
    const b = await claim(orgB, 'acme.com');
    // The unique index would refuse a second verified claim; the rule list sends it to a dispute first.
    await runVerifier(deps());
    expect((await state(a))?.status).toBe('verified');
    expect((await state(b))?.status).toBe('disputed');
  });

  it('test 6: three failed re-checks a day apart lapse it; a pass restores it', async () => {
    const id = await claim(orgA, 'acme.com');
    await runVerifier(deps());
    published = [];
    for (const i of [0, 1, 2]) {
      await nextDay(id);
      const sum = await runVerifier(deps());
      expect(sum.lapsed).toBe(i === 2 ? 1 : 0);
    }
    expect(await state(id)).toMatchObject({ status: 'lapsed', fail_count: 3, org: 'lapsed' });
    published = [controlValue(TOKEN)];
    await nextDay(id);
    expect(await runVerifier(deps())).toMatchObject({ restored: 1 });
    expect(await state(id)).toMatchObject({ status: 'verified', fail_count: 0, org: 'verified' });
  });

  it('test 6: a changed registrant lapses at once, and a passing proof does not undo it', async () => {
    const id = await claim(orgA, 'acme.com');
    await runVerifier(deps());
    registrant = 'Someone Else';
    await nextDay(id);
    expect(await runVerifier(deps())).toMatchObject({ lapsed: 1 });
    expect(await state(id)).toMatchObject({ status: 'lapsed', fail_count: 0, org: 'lapsed' });
    await nextDay(id);
    expect(await runVerifier(deps())).toMatchObject({ restored: 0 });
    expect((await state(id))?.status).toBe('lapsed');
  });

  it('an unavailable resolver neither lapses nor counts a failure', async () => {
    const id = await claim(orgA, 'acme.com');
    await runVerifier(deps());
    const down = deps();
    await nextDay(id);
    await runVerifier({
      ...down,
      txt: () => Promise.reject(Object.assign(new Error('x'), { code: 'ETIMEOUT' })),
    });
    expect(await state(id)).toMatchObject({ status: 'verified', fail_count: 0 });
  });
});
