/**
 * The pasted link, database half (T-967 part 2, docs/design/T-967.md D2 to D4). The employer's side
 * runs as `autopilot_employer` through one definer that checks the role and takes the limits; the
 * worker's side runs in the `employer_link` scope through three definers. Nothing here fetches.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export type LinkCreated =
  | { readonly kind: 'queued'; readonly id: string }
  | { readonly kind: 'invalid_url' | 'too_many_open' | 'daily_cap' };

/** Stores a link and answers at once; the worker reads it later. Owner or recruiter of a verified organisation. */
export async function employerLinkCreate(tx: Tx, url: string, trace: string): Promise<LinkCreated> {
  const res = await tx.execute<{ outcome: string; id: string | null }>(
    sql`SELECT * FROM employer_link_request_create(${url}, ${trace})`,
  );
  const row = res.rows[0];
  if (row?.outcome === 'queued' && row.id !== null) return { kind: 'queued', id: row.id };
  if (row?.outcome === 'too_many_open' || row?.outcome === 'daily_cap')
    return { kind: row.outcome };
  return { kind: 'invalid_url' };
}

export interface LinkRequestRow {
  readonly id: string;
  readonly orgId: string;
  readonly url: string;
}

/** The worker takes requests, oldest first (scope `employer_link`). */
export async function claimLinkRequests(tx: Tx, limit: number): Promise<LinkRequestRow[]> {
  const res = await tx.execute<{ id: string; org_id: string; url: string }>(
    sql`SELECT * FROM app_link_claim(${limit})`,
  );
  return res.rows.map((r) => ({ id: r.id, orgId: r.org_id, url: r.url }));
}

/** D3: may this organisation list this board? Asked before any board row is written. */
export async function linkAuthorize(
  tx: Tx,
  input: { orgId: string; ats: string; slug: string; host: string },
): Promise<boolean> {
  const res = await tx.execute<{ ok: boolean }>(
    sql`SELECT app_link_authorize(${input.orgId}::uuid, ${input.ats}, ${input.slug}, ${input.host}) AS ok`,
  );
  return res.rows[0]?.ok === true;
}

export type LinkDecision =
  | { readonly status: 'refused' | 'failed'; readonly code: string }
  | {
      readonly status: 'listed';
      readonly ats: string;
      readonly slug: string;
      readonly jobs: number;
    };

/** Records the outcome. A listed board becomes due at once; false when the request is not open. */
export async function linkDecide(tx: Tx, request: string, d: LinkDecision): Promise<boolean> {
  const code = d.status === 'listed' ? null : d.code;
  const ats = d.status === 'listed' ? d.ats : null;
  const slug = d.status === 'listed' ? d.slug : null;
  const jobs = d.status === 'listed' ? d.jobs : null;
  const res = await tx.execute<{ ok: boolean }>(
    sql`SELECT app_link_decide(${request}::uuid, ${d.status}, ${code}, ${ats}, ${slug}, ${jobs}) AS ok`,
  );
  return res.rows[0]?.ok === true;
}
