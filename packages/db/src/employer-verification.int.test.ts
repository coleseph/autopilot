/**
 * T-966 part 1, the database half: the claim and dispute tables, the partial unique index that
 * makes two verified owners of one domain impossible (AC 3), the employer role's view of its own
 * claims, and what the verifier may write. The roles' full allowlists are in verifier-role.int.test.ts.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from './__tests__/db.js';

const DENIED = '42501';
const UNIQUE = '23505';
const CHECK = '23514';
const hash = () => createHash('sha256').update(randomBytes(32)).digest();

describe.skipIf(DATABASE_URL === undefined)('T-966 claims and disputes (database)', () => {
  let db: TestDatabase;
  let admin: pg.Pool;
  const u1 = randomUUID();
  const u2 = randomUUID();
  const orgA = randomUUID();
  const orgB = randomUUID();

  beforeAll(async () => {
    db = await createTestDatabase();
    admin = db.pool;
  });
  afterAll(async () => {
    await db.drop();
  });
  beforeEach(async () => {
    await admin.query(
      'TRUNCATE employer_verification_disputes, employer_domain_claims, employer_memberships, employer_orgs, employer_users CASCADE',
    );
    for (const [id, sub] of [
      [u1, 'sub-1'],
      [u2, 'sub-2'],
    ] as const)
      await admin.query(
        'INSERT INTO employer_users (id, provider_sub, email) VALUES ($1, $2, $3)',
        [id, sub, `${sub}@acme.example`],
      );
    await admin.query(
      `INSERT INTO employer_orgs (id, name, created_by) VALUES ($1, 'Acme', $3), ($2, 'Acme Two', $4)`,
      [orgA, orgB, u1, u2],
    );
    await admin.query(
      `INSERT INTO employer_memberships (org_id, employer_user_id, role) VALUES ($1, $3, 'owner'), ($2, $4, 'owner')`,
      [orgA, orgB, u1, u2],
    );
  });

  const claim = (org: string, domain: string, status = 'pending', extra = '') =>
    admin.query<{ id: string }>(
      `INSERT INTO employer_domain_claims (org_id, domain, method, token_hash, status, expires_at, verified_at)
       VALUES ($1, $2, 'dns', $3, $4, now() + interval '14 days', ${status === 'verified' || status === 'lapsed' ? 'now()' : 'NULL'}) ${extra} RETURNING id`,
      [org, domain, hash(), status],
    );
  const state = async (q: Promise<unknown>): Promise<string | null> => {
    try {
      await q;
      return null;
    } catch (err) {
      return (err as { code?: string }).code ?? 'unknown';
    }
  };

  it('T-966 AC 3: two organisations can never both hold a verified claim on one domain', async () => {
    await claim(orgA, 'acme.com', 'verified');
    expect(await state(claim(orgB, 'acme.com', 'verified'))).toBe(UNIQUE);
    // A pending, disputed or lapsed second claim is allowed, and the first is unchanged.
    expect(await state(claim(orgB, 'acme.com', 'disputed'))).toBeNull();
    const first = await admin.query<{ status: string }>(
      "SELECT status FROM employer_domain_claims WHERE org_id = $1 AND domain = 'acme.com'",
      [orgA],
    );
    expect(first.rows).toEqual([{ status: 'verified' }]);
  });

  it('T-966 AC 3: a lapsed claim frees the domain for another organisation to verify', async () => {
    await claim(orgA, 'acme.com', 'lapsed');
    expect(await state(claim(orgB, 'acme.com', 'verified'))).toBeNull();
  });

  it('T-966 AC 3: at most one dispute is open per domain, between two different organisations', async () => {
    const open = (holder: string, claimant: string) =>
      admin.query(
        `INSERT INTO employer_verification_disputes (domain, holder_org_id, claimant_org_id) VALUES ('acme.com', $1, $2)`,
        [holder, claimant],
      );
    expect(await state(open(orgA, orgB))).toBeNull();
    expect(await state(open(orgA, orgB))).toBe(UNIQUE);
    // A second claimant cannot open another one on the same domain (condition 7 on #744), and a
    // different domain is a different dispute.
    const orgC = randomUUID();
    await admin.query(
      "INSERT INTO employer_orgs (id, name, created_by) VALUES ($1, 'Acme Three', $2)",
      [orgC, u1],
    );
    expect(await state(open(orgA, orgC))).toBe(UNIQUE);
    expect(
      await state(
        admin.query(
          "INSERT INTO employer_verification_disputes (domain, holder_org_id, claimant_org_id) VALUES ('other.com', $1, $2)",
          [orgA, orgC],
        ),
      ),
    ).toBeNull();
    expect(await state(open(orgA, orgA))).toBe(CHECK);
    // Resolving needs who, when and why together.
    expect(
      await state(
        admin.query(
          "UPDATE employer_verification_disputes SET status = 'resolved' WHERE claimant_org_id = $1",
          [orgB],
        ),
      ),
    ).toBe(CHECK);
    expect(
      await state(
        admin.query(
          `UPDATE employer_verification_disputes SET status = 'resolved', resolved_at = now(), resolved_by = $2, reason = 'holder_confirmed' WHERE claimant_org_id = $1`,
          [orgB, randomUUID()],
        ),
      ),
    ).toBeNull();
    // Once resolved, the same pair may open a new dispute later.
    expect(await state(open(orgA, orgB))).toBeNull();
  });

  it('one live claim per organisation and domain; a rejected one may be made again', async () => {
    await claim(orgA, 'acme.com');
    expect(await state(claim(orgA, 'acme.com'))).toBe(UNIQUE);
    await admin.query("UPDATE employer_domain_claims SET status = 'rejected'");
    expect(await state(claim(orgA, 'acme.com'))).toBeNull();
  });

  it('the checks refuse a malformed domain, an unknown flag or status, a short hash and a verified claim with no time', async () => {
    for (const domain of [
      'Acme.com',
      'acme',
      'acme..com',
      '-acme.com',
      'acme.com/path',
      'ac me.com',
    ])
      expect(await state(claim(orgA, domain)), domain).toBe(CHECK);
    const bad = (set: string) =>
      state(admin.query(`UPDATE employer_domain_claims SET ${set} WHERE org_id = '${orgA}'`));
    await claim(orgA, 'acme.com');
    expect(await bad("flags = ARRAY['rejected_for_free_mail']")).toBe(CHECK);
    expect(await bad("flags = ARRAY['free_mail', 'look_alike']")).toBeNull();
    expect(await bad("status = 'approved'")).toBe(CHECK);
    expect(await bad("status = 'verified'")).toBe(CHECK); // verified_at is null
    expect(await bad("token_hash = '\\x00'")).toBe(CHECK);
    expect(await bad("evidence = '[]'::jsonb")).toBe(CHECK);
    expect(await bad('fail_count = -1')).toBe(CHECK);
    expect(await bad("method = 'email'")).toBe(CHECK);
  });

  it('an organisation may be marked lapsed, and an audit row may carry no employer user for a verification action only', async () => {
    expect(
      await state(admin.query("UPDATE employer_orgs SET verification_status = 'lapsed'")),
    ).toBeNull();
    const audit = (user: string | null, action: string) =>
      admin.query(
        'INSERT INTO employer_audit_events (org_id, employer_user_id, action, trace_id) VALUES ($1, $2, $3, $4)',
        [orgA, user, action, 'trace:t966'],
      );
    expect(await state(audit(null, 'verification.lapsed'))).toBeNull();
    expect(await state(audit(null, 'members.removed'))).toBe(CHECK);
    expect(await state(audit(u1, 'members.removed'))).toBeNull();
  });

  describe('as the logins', () => {
    const asLogin = async <T>(
      kind: 'employer' | 'verifier',
      settings: Record<string, string>,
      fn: (c: pg.Client) => Promise<T>,
    ): Promise<T> => {
      const c = new pg.Client({ connectionString: await db.loginUrl(kind) });
      await c.connect();
      try {
        await c.query('BEGIN');
        for (const [k, v] of Object.entries(settings))
          await c.query('SELECT set_config($1, $2, true)', [k, v]);
        return await fn(c);
      } finally {
        await c.query('ROLLBACK').catch(() => undefined);
        await c.end();
      }
    };
    const probe = async (c: pg.Client, text: string, values: unknown[] = []) => {
      await c.query('SAVEPOINT p');
      try {
        const res = await c.query(text, values);
        await c.query('RELEASE SAVEPOINT p');
        return {
          code: null as string | null,
          rows: res.rows as Record<string, unknown>[],
          n: res.rowCount,
        };
      } catch (err) {
        await c.query('ROLLBACK TO SAVEPOINT p');
        return { code: (err as { code?: string }).code ?? 'unknown', rows: [], n: 0 };
      }
    };

    it('the employer reads its own organisation’s claims, never another’s, and never the token hash', async () => {
      await claim(orgA, 'acme.com');
      await claim(orgB, 'rival.com');
      const settings = { 'app.employer_user_id': u1, 'app.employer_org_id': orgA };
      await asLogin('employer', settings, async (c) => {
        const own = await probe(c, 'SELECT domain, status FROM employer_domain_claims');
        expect(own.rows).toEqual([{ domain: 'acme.com', status: 'pending' }]);
        expect((await probe(c, 'SELECT token_hash FROM employer_domain_claims')).code).toBe(DENIED);
        expect((await probe(c, 'SELECT * FROM employer_domain_claims')).code).toBe(DENIED);
        // No write of any kind, and nothing on disputes.
        expect((await probe(c, "UPDATE employer_domain_claims SET status = 'verified'")).code).toBe(
          DENIED,
        );
        expect((await probe(c, 'DELETE FROM employer_domain_claims')).code).toBe(DENIED);
        expect((await probe(c, 'SELECT 1 FROM employer_verification_disputes')).code).toBe(DENIED);
      });
      // With the organisation of someone with no membership, nothing is visible.
      await asLogin(
        'employer',
        { 'app.employer_user_id': u2, 'app.employer_org_id': orgA },
        async (c) => {
          expect((await probe(c, 'SELECT domain FROM employer_domain_claims')).rows).toEqual([]);
        },
      );
    });

    it('the verifier checks every claim and writes only the outcome columns', async () => {
      const a = (await claim(orgA, 'acme.com')).rows[0]?.id as string;
      await claim(orgB, 'rival.com');
      await asLogin('verifier', {}, async (c) => {
        expect(
          (await probe(c, 'SELECT domain, token_hash FROM employer_domain_claims')).rows,
        ).toHaveLength(2);
        const upd = await probe(
          c,
          `UPDATE employer_domain_claims SET status = 'verified', verified_at = now(), flags = ARRAY['look_alike'], evidence = '{"control":true}', fail_count = 0, last_checked_at = now() WHERE id = $1`,
          [a],
        );
        expect(upd.code).toBeNull();
        expect(upd.n).toBe(1);
        for (const set of [
          "domain = 'other.com'",
          'org_id = gen_random_uuid()',
          "method = 'file'",
          "token_hash = '\\x00'",
          'expires_at = now()',
        ])
          expect((await probe(c, `UPDATE employer_domain_claims SET ${set}`)).code, set).toBe(
            DENIED,
          );
        expect((await probe(c, 'DELETE FROM employer_domain_claims')).code).toBe(DENIED);
        expect(
          (
            await probe(
              c,
              `INSERT INTO employer_domain_claims (org_id, domain, method, token_hash, expires_at) VALUES ($1, 'x.com', 'dns', $2, now())`,
              [orgA, hash()],
            )
          ).code,
        ).toBe(DENIED);
        // Organisations: status only.
        expect(
          (await probe(c, "UPDATE employer_orgs SET verification_status = 'lapsed'")).code,
        ).toBeNull();
        expect((await probe(c, "UPDATE employer_orgs SET name = 'x'")).code).toBe(DENIED);
        expect((await probe(c, 'SELECT created_by FROM employer_orgs')).code).toBe(DENIED);
        expect((await probe(c, 'SELECT 1 FROM employer_users')).code).toBe(DENIED);
        expect((await probe(c, 'SELECT 1 FROM employer_memberships')).code).toBe(DENIED);
        expect((await probe(c, 'SELECT 1 FROM employer_verification_disputes')).code).toBe(DENIED);
      });
      const after = await admin.query<{ status: string }>(
        'SELECT status FROM employer_domain_claims WHERE id = $1',
        [a],
      );
      expect(after.rows[0]?.status).toBe('pending'); // rolled back with the transaction
    });

    it('the verifier audits a verification action with no employer user, and nothing else', async () => {
      await asLogin('verifier', {}, async (c) => {
        const ins = (action: string, org: string | null = orgA) =>
          probe(
            c,
            'INSERT INTO employer_audit_events (org_id, action, trace_id, subject_kind, subject_id) VALUES ($1, $2, $3, $4, $5)',
            [org, action, 'trace:t966', 'claim', 'x'],
          );
        expect((await ins('verification.checked')).code).toBeNull();
        expect((await ins('members.removed')).code).not.toBeNull();
        expect((await ins('verification.checked', null)).code).not.toBeNull();
        expect((await probe(c, 'SELECT 1 FROM employer_audit_events')).code).toBe(DENIED);
        expect(
          (
            await probe(
              c,
              `INSERT INTO employer_audit_events (org_id, employer_user_id, action, trace_id) VALUES ($1, $2, 'verification.checked', 'trace:t966')`,
              [orgA, u1],
            )
          ).code,
        ).toBe(DENIED);
      });
    });
  });
});
