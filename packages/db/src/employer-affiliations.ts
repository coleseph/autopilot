/**
 * A student organisation's affiliation to a school (T-836 part 1c, docs/design/T-835.md 3.2). Runs in
 * the transaction `withEmployerTx` opened: reads go through row security (either organisation of the
 * pair), the three writes through definers that check the owner, the kinds and the audit.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export interface AffiliationRow {
  readonly id: string;
  readonly studentOrgId: string;
  readonly schoolOrgId: string | null;
  readonly schoolName: string | null;
  readonly state: 'requested' | 'confirmed' | 'ended';
  readonly endsAt: Date | null;
  readonly createdAt: Date;
}

type Db = {
  id: string;
  student_org_id: string;
  school_org_id: string | null;
  school_name: string | null;
  state: AffiliationRow['state'];
  ends_at: string | null;
  created_at: string;
};

/** The affiliations this organisation is a side of (as the student organisation or as the school), newest first. */
export async function employerAffiliationList(tx: Tx): Promise<AffiliationRow[]> {
  const res = await tx.execute<Db>(sql`
    SELECT id, student_org_id, school_org_id, school_name, state, ends_at::text, created_at::text
      FROM org_affiliations ORDER BY created_at DESC, id DESC LIMIT 100`);
  return res.rows.map((r) => ({
    id: r.id,
    studentOrgId: r.student_org_id,
    schoolOrgId: r.school_org_id,
    schoolName: r.school_name,
    state: r.state,
    endsAt: r.ends_at === null ? null : new Date(r.ends_at),
    createdAt: new Date(r.created_at),
  }));
}

export type AffiliationRequested =
  | { readonly kind: 'created'; readonly id: string }
  | { readonly kind: 'not_student' | 'school_unverified' | 'exists' };

/** Asks a verified school organisation (or names a school not on Autopilot) to vouch for the caller's student organisation. */
export async function employerAffiliationRequest(
  tx: Tx,
  input: { readonly schoolOrgId: string } | { readonly schoolName: string },
  trace: string,
): Promise<AffiliationRequested> {
  const org = 'schoolOrgId' in input ? input.schoolOrgId : null;
  const name = 'schoolName' in input ? input.schoolName : null;
  const res = await tx.execute<{ kind: string; id: string | null }>(sql`
    SELECT kind, id FROM employer_affiliation_request(${org}::uuid, ${name}::text, ${trace})`);
  const r = res.rows[0];
  if (r === undefined) throw new Error('employer_affiliation_request returned no row');
  if (r.kind === 'created' && r.id !== null) return { kind: 'created', id: r.id };
  if (r.kind === 'not_student' || r.kind === 'school_unverified' || r.kind === 'exists')
    return { kind: r.kind };
  throw new Error('employer_affiliation_request answered an unknown kind');
}

export type AffiliationConfirmed = 'confirmed' | 'not_school' | 'not_found';

/** The school organisation's owner confirms a request; the student organisation turns verified in the same transaction. */
export async function employerAffiliationConfirm(
  tx: Tx,
  id: string,
  trace: string,
): Promise<AffiliationConfirmed> {
  const res = await tx.execute<{ r: string }>(
    sql`SELECT employer_affiliation_confirm(${id}, ${trace}) AS r`,
  );
  const r = res.rows[0]?.r;
  return r === 'confirmed' || r === 'not_school' ? r : 'not_found';
}

/** Either owner ends an open affiliation with a reason code. False when none is open for the caller's organisation. */
export async function employerAffiliationEnd(
  tx: Tx,
  id: string,
  reason: string,
  trace: string,
): Promise<boolean> {
  const res = await tx.execute<{ r: boolean }>(
    sql`SELECT employer_affiliation_end(${id}, ${reason}, ${trace}) AS r`,
  );
  return res.rows[0]?.r === true;
}
