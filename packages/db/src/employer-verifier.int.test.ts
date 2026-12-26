/**
 * T-966 part 2, test 6 (AC 4) at the database: three failed re-checks a day apart lapse a claim and
 * its organisation, a pass restores it on the same token, a changed registrant lapses at once, and
 * two passes cannot count one day twice. Everything runs on the verifier login.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from './__tests__/db.js';
import {
  dueClaims,
  expirePending,
  lapseNow,
  recordFirstCheck,
  recordRecheck,
  restore,
  type DueClaim,
} from './employer-verifier.js';

const TRACE = 'trace:t966-verifier';

describe.skipIf(DATABASE_URL === undefined)('T-966 verifier writes (database)', () => {
  let db: TestDatabase;
  let admin: pg.Pool;
  let verifier: pg.Client;
  const u1 = randomUUID();
  const orgA = randomUUID();
  const orgB = randomUUID();
  const hash = createHash('sha256').update(randomBytes(32)).digest();

  beforeAll(async () => {
    db = await createTestDatabase();
    admin = db.pool;
    verifier = new pg.Client({ connectionString: await db.loginUrl('verifier') });
    await verifier.connect();
  });
  afterAll(async () => {
    await verifier.end();
    await db.drop();
  });
  beforeEach(async () => {
    await admin.query(
      'TRUNCATE employer_domain_claims, employer_memberships, employer_orgs, employer_users CASCADE',
    );
    await admin.query(
      `INSERT INTO employer_users (id, provider_sub, email) VALUES ($1, 'sub-1', 'a@acme.example')`,
      [u1],
    );
    await admin.query(
      `INSERT INTO employer_orgs (id, name, created_by) VALUES ($1, 'Acme', $3), ($2, 'Other', $3)`,
      [orgA, orgB, u1],
    );
  });

  const insert = async (org: string, domain: string, status: string, ageHours = 48) =>
    (
      await admin.query<{ id: string }>(
        `INSERT INTO employer_domain_claims (org_id, domain, method, token_hash, status, expires_at, verified_at, last_checked_at)
         VALUES ($1, $2, 'dns', $3, $4, now() + interval '14 days',
                 CASE WHEN $4 IN ('verified', 'lapsed') THEN now() END, now() - make_interval(hours => $5)) RETURNING id`,
        [org, domain, hash, status, ageHours],
      )
    ).rows[0]?.id as string;
  const verifiedOrg = (org: string) =>
    admin.query("UPDATE employer_orgs SET verification_status = 'verified' WHERE id = $1", [org]);
  const claimOf = async (id: string): Promise<DueClaim> => {
    await verifier.query('BEGIN');
    try {
      const all = await dueClaims(verifier, 1000);
      const c = all.find((x) => x.id === id);
      if (c === undefined) throw new Error('not due');
      return c;
    } finally {
      await verifier.query('ROLLBACK');
    }
  };
  const tx = async <T>(fn: () => Promise<T>): Promise<T> => {
    await verifier.query('BEGIN');
    try {
      const out = await fn();
      await verifier.query('COMMIT');
      return out;
    } catch (e) {
      await verifier.query('ROLLBACK');
      throw e;
    }
  };
  const onClaim = async <T>(id: string, fn: (c: DueClaim) => Promise<T>): Promise<T> => {
    const c = await claimOf(id);
    return tx(() => fn(c));
  };
  const row = async (id: string) =>
    (
      await admin.query<{ status: string; fail_count: number; org: string }>(
        `SELECT c.status, c.fail_count, o.verification_status AS org
           FROM employer_domain_claims c JOIN employer_orgs o ON o.id = c.org_id WHERE c.id = $1`,
        [id],
      )
    ).rows[0];
  const ageClaim = (id: string) =>
    admin.query(
      "UPDATE employer_domain_claims SET last_checked_at = now() - interval '25 hours' WHERE id = $1",
      [id],
    );

  it('three failed re-checks a day apart lapse the claim and, with no other claim, the organisation', async () => {
    const id = await insert(orgA, 'acme.com', 'verified');
    await verifiedOrg(orgA);
    for (const [i, expected] of (['failed', 'failed', 'lapsed'] as const).entries()) {
      const c = await claimOf(id);
      expect(await tx(() => recordRecheck(verifier, c, false, TRACE))).toBe(expected);
      if (i < 2) await ageClaim(id);
    }
    expect(await row(id)).toEqual({ status: 'lapsed', fail_count: 3, org: 'lapsed' });
    const audits = await admin.query<{ action: string }>(
      'SELECT action FROM employer_audit_events WHERE subject_id = $1 ORDER BY id',
      [id],
    );
    expect(audits.rows.map((r) => r.action)).toEqual([
      'verification.recheck_failed',
      'verification.recheck_failed',
      'verification.lapsed',
    ]);
  });

  it('two failures inside 24 hours count once (the spacing and the count are one statement)', async () => {
    const id = await insert(orgA, 'acme.com', 'verified');
    const c = await claimOf(id);
    const [a, b] = await Promise.all([
      (async () => {
        const k = new pg.Client({ connectionString: await db.loginUrl('verifier') });
        await k.connect();
        const r = await k.query(
          `UPDATE employer_domain_claims SET fail_count = fail_count + 1, last_checked_at = now()
            WHERE id = $1 AND status = 'verified' AND last_checked_at <= now() - interval '24 hours'`,
          [id],
        );
        await k.end();
        return r.rowCount;
      })(),
      tx(() => recordRecheck(verifier, c, false, TRACE)),
    ]);
    expect([a === 1, b === 'failed'].filter(Boolean).length).toBeLessThanOrEqual(2);
    expect((await row(id))?.fail_count).toBe(1);
    expect(await tx(() => recordRecheck(verifier, c, false, TRACE))).toBe('skipped');
    expect((await row(id))?.fail_count).toBe(1);
  });

  it('a pass resets the count, and a pass inside 24 hours is skipped', async () => {
    const id = await insert(orgA, 'acme.com', 'verified');
    await admin.query('UPDATE employer_domain_claims SET fail_count = 2 WHERE id = $1', [id]);
    const c = await claimOf(id);
    expect(await tx(() => recordRecheck(verifier, c, true, TRACE))).toBe('ok');
    expect((await row(id))?.fail_count).toBe(0);
    expect(await tx(() => recordRecheck(verifier, c, true, TRACE))).toBe('skipped');
  });

  it('the organisation stays verified while another verified claim remains', async () => {
    const id = await insert(orgA, 'acme.com', 'verified');
    await insert(orgA, 'acme.io', 'verified');
    await verifiedOrg(orgA);
    await admin.query('UPDATE employer_domain_claims SET fail_count = 2 WHERE id = $1', [id]);
    expect(await onClaim(id, (c) => recordRecheck(verifier, c, false, TRACE))).toBe('lapsed');
    expect((await row(id))?.org).toBe('verified');
  });

  it('a pass restores a lapsed claim on the same token; a changed registrant needs a person', async () => {
    const id = await insert(orgA, 'acme.com', 'lapsed');
    await admin.query("UPDATE employer_orgs SET verification_status = 'lapsed' WHERE id = $1", [
      orgA,
    ]);
    expect(await onClaim(id, (c) => restore(verifier, c, TRACE))).toBe(true);
    expect(await row(id)).toEqual({ status: 'verified', fail_count: 0, org: 'verified' });
    // A registrant change lapses at once and is not undone by a passing proof.
    await ageClaim(id);
    expect(await onClaim(id, (c) => lapseNow(verifier, c, 'fp2', TRACE))).toBe(true);
    expect((await row(id))?.org).toBe('lapsed');
    await ageClaim(id);
    expect(await onClaim(id, (c) => restore(verifier, c, TRACE))).toBe(false);
    expect((await row(id))?.status).toBe('lapsed');
  });

  it('restore works only from lapsed and only on the same token hash', async () => {
    const id = await insert(orgA, 'acme.com', 'verified');
    const c = await claimOf(id);
    expect(await tx(() => restore(verifier, c, TRACE))).toBe(false); // not lapsed
    const lapsed = await insert(orgB, 'rival.com', 'lapsed');
    const other = {
      ...(await claimOf(lapsed)),
      tokenHash: createHash('sha256').update('x').digest(),
    };
    expect(await tx(() => restore(verifier, other, TRACE))).toBe(false); // different token
    expect((await row(lapsed))?.status).toBe('lapsed');
  });

  it('a lapsed claim stays lapsed when another organisation verified the domain meanwhile', async () => {
    const mine = await insert(orgA, 'acme.com', 'lapsed');
    await insert(orgB, 'acme.com', 'verified');
    expect(await onClaim(mine, (c) => restore(verifier, c, TRACE))).toBe(false);
    expect((await row(mine))?.status).toBe('lapsed');
  });

  it('an organisation is verified only together with a verified claim, in one transaction', async () => {
    const id = await insert(orgA, 'acme.com', 'pending');
    const c = await claimOf(id);
    expect(
      await tx(() => recordFirstCheck(verifier, c, 'verified', [], { control: true }, TRACE)),
    ).toBe(true);
    expect(await row(id)).toEqual({ status: 'verified', fail_count: 0, org: 'verified' });
    // A second claim on the same domain cannot become verified: the unique index refuses it and
    // nothing of the transaction (status, organisation) is kept.
    const rival = await insert(orgB, 'acme.com', 'pending');
    const r = await claimOf(rival);
    expect(await tx(() => recordFirstCheck(verifier, r, 'verified', [], {}, TRACE))).toBe(false);
    expect(await row(rival)).toEqual({ status: 'pending', fail_count: 0, org: 'unverified' });
  });

  it('a review outcome keeps the organisation unverified and stores the flags', async () => {
    const id = await insert(orgA, 'acme.com', 'pending');
    const c = await claimOf(id);
    await tx(() =>
      recordFirstCheck(verifier, c, 'review', ['new_domain'], { control: true }, TRACE),
    );
    expect(await row(id)).toEqual({ status: 'review', fail_count: 0, org: 'unverified' });
    const flags = await admin.query<{ flags: string[] }>(
      'SELECT flags FROM employer_domain_claims WHERE id = $1',
      [id],
    );
    expect(flags.rows[0]?.flags).toEqual(['new_domain']);
  });

  it('pending claims past their 14 days expire, and are never due', async () => {
    const id = await insert(orgA, 'acme.com', 'pending');
    await admin.query(
      "UPDATE employer_domain_claims SET expires_at = now() - interval '1 minute' WHERE id = $1",
      [id],
    );
    await verifier.query('BEGIN');
    expect((await dueClaims(verifier)).map((d) => d.id)).not.toContain(id);
    expect(await expirePending(verifier)).toEqual([id]);
    await verifier.query('COMMIT');
    expect((await row(id))?.status).toBe('expired');
  });
});
