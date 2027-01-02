/**
 * T-836 part 1b (docs/design/T-835.md 3.2): a domain claim has a side. The side is the kind of the
 * organisation, set by a trigger; a verified claim and an open dispute are unique per domain and side,
 * so a university's career centre and HR team can both verify the same domain and share nothing.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { DATABASE_URL, loginDatabase } from './__tests__/db.js';
import { ids, rows, TRACE, useEmployerWorld } from './__tests__/employer-world.js';
import { verifierDueClaims } from './employer-verifier.js';
import { withEmployerTx, withVerifierTx } from './tx.js';

describe.skipIf(DATABASE_URL === undefined)('T-836 claim sides', () => {
  const world = useEmployerWorld();
  const DOMAIN = 'uni.example';

  const org = async (kind: string): Promise<string> => {
    const id = randomUUID();
    await world.admin.query(
      `INSERT INTO employer_orgs (id, name, created_by, kind) VALUES ($1, $2, $3, $4)`,
      [id, `O ${kind}`, ids.a1, kind],
    );
    return id;
  };
  const claim = (orgId: string, method: string, status = 'pending') =>
    world.admin.query<{ side: string }>(
      `INSERT INTO employer_domain_claims (org_id, domain, method, token_hash, status, verified_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, CASE WHEN $5 = 'verified' THEN now() END, now() + interval '14 days') RETURNING side`,
      [orgId, DOMAIN, method, randomBytes(32), status],
    );

  it('T-836: the side follows the kind, and the methods follow the side', async () => {
    const hiring = await org('employer');
    const campus = await org('school');
    const student = await org('student_org');
    expect((await claim(hiring, 'dns')).rows[0]?.side).toBe('hiring');
    expect((await claim(campus, 'school_contact')).rows[0]?.side).toBe('campus');
    await expect(claim(hiring, 'school_contact')).rejects.toThrow(/method_ck/);
    await expect(claim(campus, 'dns')).rejects.toThrow(/method_ck/);
    await expect(claim(student, 'dns')).rejects.toThrow(/no domain claim/);
  });

  it('T-836: one verified claim per domain and side; the other side is free', async () => {
    const h1 = await org('employer');
    const h2 = await org('employer');
    const campus = await org('school');
    await claim(h1, 'dns', 'verified');
    await claim(campus, 'school_contact', 'verified');
    await expect(claim(h2, 'dns', 'verified')).rejects.toThrow(/verified_side_key/);
  });

  it('T-836: an open dispute is unique per domain and side', async () => {
    const a = await org('employer');
    const b = await org('employer');
    const c = await org('school');
    const d = await org('school');
    const open = (holder: string, claimant: string, side: string) =>
      world.admin.query(
        `INSERT INTO employer_verification_disputes (domain, holder_org_id, claimant_org_id, side) VALUES ($1, $2, $3, $4)`,
        [DOMAIN, holder, claimant, side],
      );
    await open(a, b, 'hiring');
    await open(c, d, 'campus');
    await expect(open(b, a, 'hiring')).rejects.toThrow(/open_side_key/);
  });

  it('T-836: the domain probe never lists a school_contact claim, and the owner’s create definer still makes hiring claims', async () => {
    const campus = await org('school');
    await claim(campus, 'school_contact');
    const made = await withEmployerTx(
      world.db,
      { employerUserId: ids.a1, orgId: ids.orgA },
      async (tx) => {
        const r = await rows<{ kind: string }>(
          tx,
          sql`SELECT kind FROM employer_claim_create('acme.example', 'dns', ${randomBytes(32)}, ${TRACE})`,
        );
        return r[0]?.kind;
      },
    );
    expect(made).toBe('created');
    const verifier = await loginDatabase(world.tdb, 'verifier');
    const due = await withVerifierTx(verifier, (tx) =>
      verifierDueClaims(tx, new Date(Date.now() + 3_600_000), 50),
    );
    expect(due.map((d) => d.method)).toEqual(['dns']);
  });
});
