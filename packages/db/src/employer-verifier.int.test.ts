/**
 * T-966 part 2, the store the verifier worker writes through: which claims are due, one
 * conditional UPDATE per rule (24-hour spacing, third failure lapses, restore only from lapsed on
 * the same token), the organisation's status moving in the same transaction, and audit rows with no
 * employer user. Everything here runs as the deployed verifier login.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Database } from './client.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDatabase,
  type TestDatabase,
} from './__tests__/db.js';
import {
  verifierAudit,
  verifierDomainContext,
  verifierDueClaims,
  verifierExpireClaim,
  verifierKnownDomains,
  verifierLapseNow,
  verifierRecordFailure,
  verifierRecordPass,
  verifierRestoreClaim,
  verifierSettleClaim,
  verifierTouchLapsed,
} from './employer-verifier.js';
import { withVerifierTx } from './tx.js';

const T0 = new Date('2026-12-20T12:00:00Z');
const at = (hours: number) => new Date(T0.getTime() + hours * 3_600_000);
const TRACE = 'a'.repeat(32);
const RULE = { lapseAfter: 3, spacingHours: 24 };

describe.skipIf(DATABASE_URL === undefined)('T-966 verifier store', () => {
  let tdb: TestDatabase;
  let admin: pg.Pool;
  let db: Database;
  const user = randomUUID();
  let orgA = randomUUID();
  let orgB = randomUUID();
  const tokenA = randomBytes(32);
  /** Audit rows are append-only and survive the reset, so each test reads only rows after this. */
  let mark = new Date();

  beforeAll(async () => {
    tdb = await createTestDatabase();
    admin = tdb.pool;
    db = await loginDatabase(tdb, 'verifier');
  });
  afterAll(async () => {
    await tdb.drop();
  });
  beforeEach(async () => {
    await admin.query(
      'TRUNCATE employer_verification_disputes, employer_domain_claims, employer_memberships, employer_users CASCADE',
    );
    mark = new Date(Date.now() - 1000);
    orgA = randomUUID();
    orgB = randomUUID();
    await admin.query("DELETE FROM company_boards WHERE slug LIKE 't966-%'");
    await admin.query("DELETE FROM companies WHERE normalized_name LIKE 't966-%'");
    await admin.query(
      `INSERT INTO employer_users (id, provider_sub, email) VALUES ($1, 'sub-1', 'a@acme.example')`,
      [user],
    );
    await admin.query(
      `INSERT INTO employer_orgs (id, name, created_by, verification_status) VALUES ($1, 'Acme', $3, 'pending'), ($2, 'Acme Two', $3, 'pending')`,
      [orgA, orgB, user],
    );
  });

  const claim = async (
    org: string,
    domain: string,
    status: string,
    over: { token?: Buffer; checked?: Date | null; failCount?: number; expires?: Date } = {},
  ): Promise<string> => {
    const verified = status === 'verified' || status === 'lapsed';
    const r = await admin.query<{ id: string }>(
      `INSERT INTO employer_domain_claims (org_id, domain, method, token_hash, status, fail_count, last_checked_at, verified_at, expires_at)
       VALUES ($1, $2, 'dns', $3, $4, $5, $6, $7, $8) RETURNING id`,
      [
        org,
        domain,
        createHash('sha256')
          .update(over.token ?? randomBytes(32))
          .digest(),
        status,
        over.failCount ?? 0,
        over.checked === undefined ? null : over.checked,
        verified ? at(-100) : null,
        over.expires ?? at(24 * 14),
      ],
    );
    return r.rows[0]?.id ?? '';
  };
  const row = async (id: string) =>
    (
      await admin.query<{ status: string; fail_count: number; flags: string[]; evidence: object }>(
        'SELECT status, fail_count, flags, evidence FROM employer_domain_claims WHERE id = $1',
        [id],
      )
    ).rows[0];
  const orgStatus = async (id: string) =>
    (
      await admin.query<{ verification_status: string }>(
        'SELECT verification_status FROM employer_orgs WHERE id = $1',
        [id],
      )
    ).rows[0]?.verification_status;
  const audits = async () =>
    (
      await admin.query<{ action: string; employer_user_id: string | null; trace_id: string }>(
        'SELECT action, employer_user_id, trace_id FROM employer_audit_events WHERE created_at >= $1 AND org_id IN ($2, $3) ORDER BY created_at, id',
        [mark, orgA, orgB],
      )
    ).rows;
  const verifierTx = <T>(fn: Parameters<typeof withVerifierTx<T>>[1]) => withVerifierTx(db, fn);

  it('T-966 AC 4: due claims are unverified ones every 15 minutes and verified ones daily', async () => {
    const fresh = await claim(orgA, 'a.example', 'pending');
    const stale = await claim(orgA, 'b.example', 'review', { checked: at(-1) });
    await claim(orgA, 'c.example', 'pending', { checked: at(-0.1) });
    const daily = await claim(orgA, 'd.example', 'verified', { checked: at(-25) });
    await claim(orgA, 'e.example', 'verified', { checked: at(-23) });
    const lapsed = await claim(orgA, 'f.example', 'lapsed', { checked: at(-30) });
    const expired = await claim(orgA, 'g.example', 'pending', {
      checked: at(-0.1),
      expires: at(-1),
    });
    await claim(orgA, 'h.example', 'rejected');
    const due = await verifierTx((tx) => verifierDueClaims(tx, T0, 50));
    expect(due.map((d) => d.id).sort()).toEqual([fresh, stale, daily, lapsed, expired].sort());
    const one = due.find((d) => d.id === fresh);
    expect(one?.tokenHashHex).toMatch(/^[0-9a-f]{64}$/);
    expect(await verifierTx((tx) => verifierDueClaims(tx, T0, 2))).toHaveLength(2);
  });

  it('T-966 AC 3: settling a clean claim verifies it, flips the organisation and audits without a user', async () => {
    const id = await claim(orgA, 'acme.com', 'pending');
    const out = await verifierTx((tx) =>
      verifierSettleClaim(tx, {
        claimId: id,
        outcome: 'verified',
        flags: [],
        evidence: { workEmail: true, control: true, business: true },
        now: T0,
        traceId: TRACE,
      }),
    );
    expect(out).toBe('verified');
    expect((await row(id))?.status).toBe('verified');
    expect(await orgStatus(orgA)).toBe('verified');
    expect(await audits()).toEqual([
      { action: 'verification.verified', employer_user_id: null, trace_id: TRACE },
    ]);
  });

  it('T-836: a claim never changes a student organisation: a school verifies it, not a claim', async () => {
    // The claim goes in first: the side trigger refuses a claim on a student organisation at insert.
    const id = await claim(orgA, 'club.example', 'pending');
    await admin.query(
      "UPDATE employer_orgs SET kind = 'student_org', verification_status = 'lapsed' WHERE id = $1",
      [orgA],
    );
    const out = await verifierTx((tx) =>
      verifierSettleClaim(tx, {
        claimId: id,
        outcome: 'verified',
        flags: [],
        evidence: { control: true },
        now: T0,
        traceId: TRACE,
      }),
    );
    expect(out).toBe('verified');
    expect(await orgStatus(orgA)).toBe('lapsed');
  });

  it('T-966 AC 3: when another organisation verified the domain first, the second settles as disputed', async () => {
    await claim(orgA, 'acme.com', 'verified', { checked: T0 });
    const id = await claim(orgB, 'acme.com', 'pending');
    const out = await verifierTx((tx) =>
      verifierSettleClaim(tx, {
        claimId: id,
        outcome: 'verified',
        flags: ['already_claimed'],
        evidence: { control: true },
        now: T0,
        traceId: TRACE,
      }),
    );
    expect(out).toBe('disputed');
    expect((await row(id))?.status).toBe('disputed');
    expect(await orgStatus(orgB)).toBe('pending');
    const ctx = await verifierTx((tx) =>
      verifierDomainContext(tx, { id, orgId: orgB, domain: 'acme.com' }),
    );
    expect(ctx.verifiedByOther).toBe(true);
  });

  it('settles a pending or review outcome with its flags, and leaves a verified claim alone', async () => {
    const id = await claim(orgA, 'acme.com', 'pending');
    const settle = (outcome: 'pending' | 'review', claimId: string) =>
      verifierTx((tx) =>
        verifierSettleClaim(tx, {
          claimId,
          outcome,
          flags: ['new_domain', 'no_business_record'],
          evidence: { control: true },
          now: T0,
          traceId: TRACE,
        }),
      );
    expect(await settle('review', id)).toBe('review');
    expect((await row(id))?.flags).toEqual(['new_domain', 'no_business_record']);
    const done = await claim(orgB, 'zed.com', 'verified', { checked: T0 });
    expect(await settle('review', done)).toBeNull();
    expect((await row(done))?.status).toBe('verified');
  });

  it('T-966 AC 4: the third failure a day apart lapses the claim and the organisation', async () => {
    await admin.query("UPDATE employer_orgs SET verification_status = 'verified' WHERE id = $1", [
      orgA,
    ]);
    const id = await claim(orgA, 'acme.com', 'verified', { checked: at(-24) });
    const fail = (h: number) =>
      verifierTx((tx) =>
        verifierRecordFailure(tx, { claimId: id, now: at(h), traceId: TRACE, ...RULE }),
      );
    expect(await fail(0)).toBe('counted');
    expect(await fail(1)).toBe('not_counted');
    expect(await fail(23)).toBe('not_counted');
    expect((await row(id))?.fail_count).toBe(1);
    expect(await fail(24)).toBe('counted');
    expect(await orgStatus(orgA)).toBe('verified');
    expect(await fail(48)).toBe('lapsed');
    expect((await row(id))?.status).toBe('lapsed');
    expect(await orgStatus(orgA)).toBe('lapsed');
    expect(await fail(72)).toBe('not_counted');
    expect((await audits()).map((a) => a.action)).toEqual([
      'verification.recheck_failed',
      'verification.recheck_failed',
      'verification.lapsed',
    ]);
  });

  it('T-966 AC 4: a pass resets the count, and one lapsed claim leaves an organisation with another verified', async () => {
    await admin.query("UPDATE employer_orgs SET verification_status = 'verified' WHERE id = $1", [
      orgA,
    ]);
    const id = await claim(orgA, 'acme.com', 'verified', { checked: at(-24), failCount: 2 });
    await claim(orgA, 'acme.io', 'verified', { checked: at(-1) });
    expect(
      await verifierTx((tx) => verifierRecordPass(tx, { claimId: id, now: at(0), traceId: TRACE })),
    ).toBe(true);
    expect((await row(id))?.fail_count).toBe(0);
    await admin.query(
      'UPDATE employer_domain_claims SET fail_count = 2, last_checked_at = $2 WHERE id = $1',
      [id, at(-24)],
    );
    expect(
      await verifierTx((tx) =>
        verifierRecordFailure(tx, { claimId: id, now: at(0), traceId: TRACE, ...RULE }),
      ),
    ).toBe('lapsed');
    expect(await orgStatus(orgA)).toBe('verified');
  });

  it('T-966 AC 4: a changed registration lapses at once, with no counting', async () => {
    await admin.query("UPDATE employer_orgs SET verification_status = 'verified' WHERE id = $1", [
      orgA,
    ]);
    const id = await claim(orgA, 'acme.com', 'verified', { checked: at(-1) });
    expect(
      await verifierTx((tx) =>
        verifierLapseNow(tx, { claimId: id, now: at(0), traceId: TRACE, reason: 'rdap_changed' }),
      ),
    ).toBe(true);
    expect(await row(id)).toMatchObject({ status: 'lapsed', evidence: { lapse: 'rdap_changed' } });
    expect(await orgStatus(orgA)).toBe('lapsed');
  });

  it('T-966 AC 4: a lapsed claim is restored only on the same token, and not onto a domain someone else verified', async () => {
    const id = await claim(orgA, 'acme.com', 'lapsed', { token: tokenA });
    await admin.query("UPDATE employer_orgs SET verification_status = 'lapsed' WHERE id = $1", [
      orgA,
    ]);
    const hex = (b: Buffer) => createHash('sha256').update(b).digest('hex');
    const restore = (tokenHashHex: string) =>
      verifierTx((tx) =>
        verifierRestoreClaim(tx, { claimId: id, now: at(0), traceId: TRACE, tokenHashHex }),
      );
    expect(await restore(hex(randomBytes(32)))).toBe('not_restorable');
    expect((await row(id))?.status).toBe('lapsed');
    await claim(orgB, 'acme.com', 'verified', { checked: at(-1) });
    expect(await restore(hex(tokenA))).toBe('domain_taken');
    expect((await row(id))?.status).toBe('lapsed');
    await admin.query("UPDATE employer_domain_claims SET status = 'lapsed' WHERE org_id = $1", [
      orgB,
    ]);
    expect(await restore(hex(tokenA))).toBe('restored');
    expect(await orgStatus(orgA)).toBe('verified');
    expect(await restore(hex(tokenA))).toBe('not_restorable');
  });

  it('closes an expired claim and re-dates a lapsed one that failed again', async () => {
    const old = await claim(orgA, 'old.example', 'pending', { expires: at(-1) });
    const fresh = await claim(orgA, 'new.example', 'pending');
    expect(
      await verifierTx((tx) => verifierExpireClaim(tx, { claimId: old, now: T0, traceId: TRACE })),
    ).toBe(true);
    expect(
      await verifierTx((tx) =>
        verifierExpireClaim(tx, { claimId: fresh, now: T0, traceId: TRACE }),
      ),
    ).toBe(false);
    const lapsed = await claim(orgA, 'x.example', 'lapsed', { checked: at(-30) });
    await verifierTx((tx) => verifierTouchLapsed(tx, { claimId: lapsed, now: T0, traceId: TRACE }));
    const due = await verifierTx((tx) => verifierDueClaims(tx, T0, 50));
    expect(due.map((d) => d.id)).not.toContain(lapsed);
  });

  it('T-966 AC 2: business record needs a live board, and known domains list companies once', async () => {
    const co = randomUUID();
    await admin.query(
      `INSERT INTO companies (id, name, normalized_name, domain) VALUES ($1, 'Acme', 't966-acme', 'acme.com')`,
      [co],
    );
    const id = await claim(orgA, 'acme.com', 'pending');
    const ctx = () =>
      verifierTx((tx) => verifierDomainContext(tx, { id, orgId: orgA, domain: 'acme.com' }));
    expect((await ctx()).business).toBe(false);
    await admin.query(
      `INSERT INTO company_boards (company_id, ats, slug, url) VALUES ($1, 'greenhouse', 't966-acme', 'https://boards.greenhouse.io/t966-acme')`,
      [co],
    );
    // T-894 AC 4: a board somebody typed in and nobody confirmed is no business record.
    expect((await ctx()).business).toBe(false);
    await admin.query("UPDATE company_boards SET confirmed_via = 'import' WHERE company_id = $1", [
      co,
    ]);
    expect((await ctx()).business).toBe(true);
    expect(await verifierTx((tx) => verifierKnownDomains(tx))).toContain('acme.com');
    await verifierTx((tx) => verifierAudit(tx, orgA, 'verification.note', id, TRACE));
    expect((await audits()).at(-1)?.action).toBe('verification.note');
  });
});
