/**
 * The owner's side of a domain claim (T-966 part 3b, docs/design/T-966.md section 6). Runs in the
 * transaction `withEmployerTx` opened, as `autopilot_employer`: the claims of the organisation are
 * readable through row security, and the three writes go through definers that check the owner,
 * the limits and the audit. The token never reaches the database: only its hash does.
 */
import { sql } from 'drizzle-orm';
import type { ClaimStatus } from './employer-verifier.js';
import type { Tx } from './tx.js';

export interface ClaimRow {
  readonly id: string;
  readonly domain: string;
  readonly method: 'dns' | 'file';
  readonly status: ClaimStatus;
  readonly flags: readonly string[];
  readonly failCount: number;
  readonly lastCheckedAt: Date | null;
  readonly verifiedAt: Date | null;
  readonly expiresAt: Date;
  readonly createdAt: Date;
}

type Db = {
  id: string;
  domain: string;
  method: string;
  status: string;
  flags: string[];
  fail_count: number;
  last_checked_at: string | null;
  verified_at: string | null;
  expires_at: string;
  created_at: string;
};

const date = (v: string | null): Date | null => (v === null ? null : new Date(v));

/** The organisation's claims, newest first. Never the token hash (the role has no grant on it). */
export async function employerClaimList(tx: Tx): Promise<ClaimRow[]> {
  const res = await tx.execute<Db>(sql`
    SELECT id, domain, method, status, flags, fail_count, last_checked_at::text,
           verified_at::text, expires_at::text, created_at::text
      FROM employer_domain_claims ORDER BY created_at DESC, id`);
  return res.rows.map((r) => ({
    id: r.id,
    domain: r.domain,
    method: r.method === 'file' ? 'file' : 'dns',
    status: r.status as ClaimStatus,
    flags: r.flags,
    failCount: r.fail_count,
    lastCheckedAt: date(r.last_checked_at),
    verifiedAt: date(r.verified_at),
    expiresAt: new Date(r.expires_at),
    createdAt: new Date(r.created_at),
  }));
}

export type ClaimCreated =
  | { readonly kind: 'created'; readonly id: string; readonly expiresAt: Date }
  | { readonly kind: 'too_many_open' | 'daily_cap' | 'exists' };

export async function employerClaimCreate(
  tx: Tx,
  input: { readonly domain: string; readonly method: 'dns' | 'file'; readonly tokenHash: Buffer },
  trace: string,
): Promise<ClaimCreated> {
  const res = await tx.execute<{ kind: string; id: string | null; expires_at: string | null }>(sql`
    SELECT kind, id, expires_at::text FROM employer_claim_create(
      ${input.domain}, ${input.method}, ${input.tokenHash}, ${trace})`);
  const r = res.rows[0];
  if (r === undefined) throw new Error('employer_claim_create returned no row');
  if (r.kind === 'created' && r.id !== null && r.expires_at !== null)
    return { kind: 'created', id: r.id, expiresAt: new Date(r.expires_at) };
  if (r.kind === 'too_many_open' || r.kind === 'daily_cap' || r.kind === 'exists')
    return { kind: r.kind };
  throw new Error('employer_claim_create answered an unknown kind');
}

export type ClaimCheck = 'queued' | 'too_soon' | 'not_checkable' | 'not_found';

export async function employerClaimCheck(
  tx: Tx,
  claimId: string,
  trace: string,
): Promise<ClaimCheck> {
  const res = await tx.execute<{ r: string }>(
    sql`SELECT employer_claim_check(${claimId}, ${trace}) AS r`,
  );
  const r = res.rows[0]?.r;
  if (r === 'queued' || r === 'too_soon' || r === 'not_checkable') return r;
  return 'not_found';
}

export type ClaimWithdrawn = 'withdrawn' | 'verified' | 'not_found';

export async function employerClaimWithdraw(
  tx: Tx,
  claimId: string,
  trace: string,
): Promise<ClaimWithdrawn> {
  const res = await tx.execute<{ r: string }>(
    sql`SELECT employer_claim_withdraw(${claimId}, ${trace}) AS r`,
  );
  const r = res.rows[0]?.r;
  return r === 'withdrawn' || r === 'verified' ? r : 'not_found';
}
