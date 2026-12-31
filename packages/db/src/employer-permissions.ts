/**
 * The employer's side of claiming crawled jobs (T-967 part 3, docs/design/T-967.md D5 to D10). Runs in the
 * transaction `withEmployerTx` opened, as `autopilot_employer`: the organisation's own rows are readable
 * through row security, and every write goes through a definer that checks the role, the verified
 * organisation and the domain, and writes the audit row. A definer's refusal reaches the caller as a
 * `ClaimRefusal` with a stable code, never as the database's text.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export type ClaimRefusalCode =
  'not_your_domain' | 'permission_exists' | 'not_allowed' | 'not_found';

export class ClaimRefusal extends Error {
  constructor(readonly code: ClaimRefusalCode) {
    super(code);
  }
}

/** Maps a definer's exception to a refusal code; anything else is rethrown. */
async function refusing<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    const cause = (err as { cause?: { code?: unknown; message?: unknown } }).cause;
    const code = cause?.code ?? (err as { code?: unknown }).code;
    const raw = cause?.message ?? (err as { message?: unknown }).message;
    const message = typeof raw === 'string' ? raw : '';
    if (code === '23505' || message.includes('permission_exists'))
      throw new ClaimRefusal('permission_exists');
    if (message.includes('not_your_domain')) throw new ClaimRefusal('not_your_domain');
    if (code === 'P0002' || message.includes('permission not found'))
      throw new ClaimRefusal('not_found');
    if (code === '42501') throw new ClaimRefusal('not_allowed');
    throw err;
  }
}

export interface PermissionRow {
  readonly id: string;
  readonly companyId: string;
  readonly textVersion: string;
  readonly showsDescription: boolean;
  readonly grantedAt: Date;
  readonly withdrawnAt: Date | null;
  readonly claimedJobs: number;
}

/** The organisation's permissions, newest first, with the number of jobs now claimed under each. */
export async function employerPermissionList(tx: Tx): Promise<PermissionRow[]> {
  const res = await tx.execute<{
    id: string;
    company_id: string;
    text_version: string;
    shows_description: boolean;
    granted_at: string;
    withdrawn_at: string | null;
    claimed: number;
  }>(sql`
    SELECT p.id, p.company_id, p.text_version, p.shows_description, p.granted_at::text, p.withdrawn_at::text,
           (SELECT count(*)::int FROM employer_claimed_jobs c WHERE c.permission_id = p.id AND c.released_at IS NULL) AS claimed
      FROM employer_permissions p ORDER BY p.granted_at DESC, p.id`);
  return res.rows.map((r) => ({
    id: r.id,
    companyId: r.company_id,
    textVersion: r.text_version,
    showsDescription: r.shows_description,
    grantedAt: new Date(r.granted_at),
    withdrawnAt: r.withdrawn_at === null ? null : new Date(r.withdrawn_at),
    claimedJobs: r.claimed,
  }));
}

export interface LinkRow {
  readonly id: string;
  readonly url: string;
  readonly status: string;
  readonly code: string | null;
  readonly jobCount: number | null;
  readonly createdAt: Date;
}

/** The organisation's pasted links, newest first. The URL is shown to its own organisation only. */
export async function employerLinkList(tx: Tx): Promise<LinkRow[]> {
  const res = await tx.execute<{
    id: string;
    url: string;
    status: string;
    code: string | null;
    job_count: number | null;
    created_at: string;
  }>(sql`
    SELECT id, url, status, code, job_count, created_at::text
      FROM employer_link_requests ORDER BY created_at DESC, id LIMIT 50`);
  return res.rows.map((r) => ({
    id: r.id,
    url: r.url,
    status: r.status,
    code: r.code,
    jobCount: r.job_count,
    createdAt: new Date(r.created_at),
  }));
}

/** Owner only. Stores the exact text shown at the tap; returns the permission id. */
export function employerPermissionGrant(
  tx: Tx,
  input: { companyId: string; textVersion: string; text: string; showsDescription: boolean },
  trace: string,
): Promise<string> {
  return refusing(async () => {
    const res = await tx.execute<{ id: string }>(
      sql`SELECT employer_grant_permission(${input.companyId}::uuid, ${input.textVersion}, ${input.text}, ${input.showsDescription}, ${trace}) AS id`,
    );
    return res.rows[0]?.id ?? '';
  });
}

export interface ClaimableJob {
  readonly jobId: string;
  readonly title: string;
}

/** The jobs of the permission's company that pass the domain and board checks, never their text. */
export function employerClaimable(
  tx: Tx,
  permission: string,
  limit: number,
  trace: string,
): Promise<ClaimableJob[]> {
  return refusing(async () => {
    const res = await tx.execute<{ job_id: string; title: string }>(
      sql`SELECT * FROM employer_claimable_jobs(${permission}::uuid, ${limit}, ${trace})`,
    );
    return res.rows.map((r) => ({ jobId: r.job_id, title: r.title }));
  });
}

/** Claims the jobs that pass the checks and skips the rest; returns how many were claimed. */
export function employerClaimJobs(
  tx: Tx,
  permission: string,
  jobIds: readonly string[],
  trace: string,
): Promise<number> {
  return refusing(async () => {
    const list = sql.join(
      jobIds.map((j) => sql`${j}::uuid`),
      sql`, `,
    );
    const res = await tx.execute<{ n: number }>(
      sql`SELECT employer_claim_jobs(${permission}::uuid, ARRAY[${list}]::uuid[], ${trace}) AS n`,
    );
    return res.rows[0]?.n ?? 0;
  });
}

/** Owner only. Releases every claim under the permission; 0 when it is unknown or already withdrawn. */
export function employerPermissionWithdraw(
  tx: Tx,
  permission: string,
  trace: string,
): Promise<number> {
  return refusing(async () => {
    const res = await tx.execute<{ n: number }>(
      sql`SELECT employer_withdraw_permission(${permission}::uuid, ${trace}) AS n`,
    );
    return res.rows[0]?.n ?? 0;
  });
}

export type DeliveryChoice = 'in_app' | 'email' | 'hiring_system';

/** Sets the delivery answer on every active claim of the organisation (D10); returns how many. */
export function employerSetDelivery(
  tx: Tx,
  choice: DeliveryChoice,
  trace: string,
): Promise<number> {
  return refusing(async () => {
    const res = await tx.execute<{ n: number }>(
      sql`SELECT employer_set_delivery_choice(${choice}, ${trace}) AS n`,
    );
    return res.rows[0]?.n ?? 0;
  });
}

export interface OrgCompany {
  readonly companyId: string;
  readonly name: string;
}

/** The organisation's own companies (domain under a verified claim), for choosing whom to give permission for. */
export async function employerOrgCompanies(tx: Tx): Promise<OrgCompany[]> {
  return refusing(async () => {
    const res = await tx.execute<{ company_id: string; name: string }>(
      sql`SELECT company_id, name FROM employer_org_companies()`,
    );
    return res.rows.map((r) => ({ companyId: r.company_id, name: r.name }));
  });
}
