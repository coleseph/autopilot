/**
 * T-836 part 1c (docs/design/T-835.md 3.2): a student organisation is verified by a verified school
 * organisation's owner, and only by that; ending a confirmed affiliation takes the verification back.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { DATABASE_URL } from './__tests__/db.js';
import { ids, TRACE, useEmployerWorld } from './__tests__/employer-world.js';
import {
  employerAffiliationConfirm,
  employerAffiliationEnd,
  employerAffiliationList,
  employerAffiliationRequest,
} from './employer-affiliations.js';
import { employerClaimCreate } from './employer-claims.js';
import { employerSearchCards } from './employer-search.js';
import { withEmployerTx } from './tx.js';
import { sql } from 'drizzle-orm';

const refused = (re: RegExp) => (e: { cause?: { message?: string } }) =>
  re.test(e.cause?.message ?? '');

describe.skipIf(DATABASE_URL === undefined)('T-836 affiliations', () => {
  const world = useEmployerWorld();

  /** An organisation of the kind, owned by the user (a1 for the school, b1 for the student organisation). */
  const org = async (kind: string, owner: string, status = 'unverified'): Promise<string> => {
    const id = randomUUID();
    await world.admin.query(
      `INSERT INTO employer_orgs (id, name, created_by, kind, verification_status) VALUES ($1, $2, $3, $4, $5)`,
      [id, `O ${kind}`, owner, kind, status],
    );
    await world.admin.query(
      `INSERT INTO employer_memberships (org_id, employer_user_id, role) VALUES ($1, $2, 'owner')`,
      [id, owner],
    );
    return id;
  };
  const status = async (id: string): Promise<string | undefined> =>
    (
      await world.admin.query<{ s: string }>(
        'SELECT verification_status AS s FROM employer_orgs WHERE id = $1',
        [id],
      )
    ).rows[0]?.s;
  const as = <T>(user: string, orgId: string, fn: Parameters<typeof withEmployerTx<T>>[2]) =>
    withEmployerTx(world.db, { employerUserId: user, orgId }, fn);

  it('T-836: the school owner confirms, the student organisation turns verified, and ending lapses it', async () => {
    const school = await org('school', ids.a1, 'verified');
    const student = await org('student_org', ids.b1);
    const made = await as(ids.b1, student, (tx) =>
      employerAffiliationRequest(tx, { schoolOrgId: school }, TRACE),
    );
    expect(made.kind).toBe('created');
    const id = made.kind === 'created' ? made.id : '';
    expect(await status(student)).toBe('pending');
    // The student organisation cannot confirm its own request.
    expect(await as(ids.b1, student, (tx) => employerAffiliationConfirm(tx, id, TRACE))).toBe(
      'not_school',
    );
    expect(await as(ids.a1, school, (tx) => employerAffiliationConfirm(tx, id, TRACE))).toBe(
      'confirmed',
    );
    expect(await status(student)).toBe('verified');
    const seen = await as(ids.a1, school, (tx) => employerAffiliationList(tx));
    expect(seen).toMatchObject([{ id, state: 'confirmed', schoolOrgId: school }]);
    expect(seen[0]?.endsAt?.getTime()).toBeGreaterThan(Date.now() + 360 * 86_400_000);
    expect(
      await as(ids.a1, school, (tx) => employerAffiliationEnd(tx, id, 'school_ended', TRACE)),
    ).toBe(true);
    expect(await status(student)).toBe('lapsed');
    expect(
      await as(ids.a1, school, (tx) => employerAffiliationEnd(tx, id, 'school_ended', TRACE)),
    ).toBe(false);
    const audit = await world.admin.query<{ action: string }>(
      `SELECT action FROM employer_audit_events WHERE action LIKE 'affiliation.%' ORDER BY created_at, id`,
    );
    expect(audit.rows.map((r) => r.action).sort()).toEqual([
      'affiliation.confirmed',
      'affiliation.ended',
      'affiliation.requested',
    ]);
  });

  it('T-836: only a student organisation asks, only of a verified school, one at a time', async () => {
    const school = await org('school', ids.a1, 'verified');
    const unverified = await org('school', ids.a2);
    const employer = await org('employer', ids.b1);
    const student = await org('student_org', ids.b1);
    expect(
      await as(ids.b1, employer, (tx) =>
        employerAffiliationRequest(tx, { schoolOrgId: school }, TRACE),
      ),
    ).toEqual({ kind: 'not_student' });
    expect(
      await as(ids.b1, student, (tx) =>
        employerAffiliationRequest(tx, { schoolOrgId: unverified }, TRACE),
      ),
    ).toEqual({ kind: 'school_unverified' });
    expect(
      (
        await as(ids.b1, student, (tx) =>
          employerAffiliationRequest(tx, { schoolName: ' State College ' }, TRACE),
        )
      ).kind,
    ).toBe('created');
    expect(
      await as(ids.b1, student, (tx) =>
        employerAffiliationRequest(tx, { schoolOrgId: school }, TRACE),
      ),
    ).toEqual({ kind: 'exists' });
  });

  it('T-836: a recruiter cannot confirm, a request can be declined, and the other school sees nothing', async () => {
    const school = await org('school', ids.a1, 'verified');
    const other = await org('school', ids.b1, 'verified');
    await world.admin.query(
      `INSERT INTO employer_memberships (org_id, employer_user_id, role) VALUES ($1, $2, 'recruiter')`,
      [school, ids.a2],
    );
    const student = await org('student_org', ids.b1);
    const made = await as(ids.b1, student, (tx) =>
      employerAffiliationRequest(tx, { schoolOrgId: school }, TRACE),
    );
    const id = made.kind === 'created' ? made.id : '';
    await expect(
      as(ids.a2, school, (tx) => employerAffiliationConfirm(tx, id, TRACE)),
    ).rejects.toSatisfy((e: { cause?: { message?: string } }) =>
      /owner/.test(e.cause?.message ?? ''),
    );
    expect(await as(ids.b1, other, (tx) => employerAffiliationList(tx))).toEqual([]);
    expect(await as(ids.b1, other, (tx) => employerAffiliationConfirm(tx, id, TRACE))).toBe(
      'not_found',
    );
    expect(await as(ids.b1, other, (tx) => employerAffiliationEnd(tx, id, 'x', TRACE))).toBe(false);
    expect(
      await as(ids.a1, school, (tx) => employerAffiliationEnd(tx, id, 'declined', TRACE)),
    ).toBe(true);
    expect(await status(student)).toBe('unverified');
    await expect(
      as(ids.a1, school, (tx) => employerAffiliationEnd(tx, id, 'Bad Reason', TRACE)),
    ).rejects.toSatisfy((e: { cause?: { message?: string } }) =>
      /code/.test(e.cause?.message ?? ''),
    );
  });
  it('T-836: a verified student organisation is refused by the definers that trust `verified`', async () => {
    const school = await org('school', ids.a1, 'verified');
    const student = await org('student_org', ids.b1);
    const made = await as(ids.b1, student, (tx) =>
      employerAffiliationRequest(tx, { schoolOrgId: school }, TRACE),
    );
    const id = made.kind === 'created' ? made.id : '';
    await as(ids.a1, school, (tx) => employerAffiliationConfirm(tx, id, TRACE));
    expect(await status(student)).toBe('verified');
    // Candidate search: the definer itself refuses, not only the route.
    await expect(
      as(ids.b1, student, (tx) =>
        employerSearchCards(tx, {
          key: Buffer.alloc(32, 1),
          filters: { workModes: ['remote'] },
          page: 0,
          trace: TRACE,
        }),
      ),
    ).rejects.toSatisfy(refused(/not allowed/));
    // Publishing and reopening a job, whatever the route lets through.
    await expect(
      as(ids.b1, student, (tx) =>
        tx.execute(
          sql`SELECT employer_reopen_job(${randomUUID()}::uuid, now() + interval '1 day', ${TRACE})`,
        ),
      ),
    ).rejects.toSatisfy(refused(/org_not_verified/));
    await expect(
      as(ids.b1, student, (tx) =>
        tx.execute(
          sql`SELECT * FROM employer_publish_job(${randomUUID()}::uuid, '{}'::jsonb, 'h', 'b', true, ${TRACE})`,
        ),
      ),
    ).rejects.toSatisfy(refused(/org_not_verified/));
  });

  it('T-836: a student organisation cannot open a domain claim, and an employer still can', async () => {
    const student = await org('student_org', ids.b1);
    await expect(
      as(ids.b1, student, (tx) =>
        employerClaimCreate(
          tx,
          { domain: 'club.example', method: 'dns', tokenHash: Buffer.alloc(32, 2) },
          TRACE,
        ),
      ),
    ).rejects.toSatisfy(refused(/no domain claim/));
    const employer = await org('employer', ids.a1);
    const made = await as(ids.a1, employer, (tx) =>
      employerClaimCreate(
        tx,
        { domain: 'acme-t836.example', method: 'dns', tokenHash: Buffer.alloc(32, 3) },
        TRACE,
      ),
    );
    expect(made.kind).toBe('created');
  });
});
