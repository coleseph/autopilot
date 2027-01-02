/**
 * Employer verification store (T-966 part 2). Every function takes the transaction
 * `withVerifierTx` opened, so it runs as `autopilot_verifier`: read every domain claim, write only
 * the outcome columns, read `companies` and `company_boards` by column, insert `verification.*`
 * audit rows. No function here reads a candidate or employer user table; the role could not.
 *
 * Time is a parameter (`now`), never `now()`, so the 24-hour spacing is testable. Each change of
 * state is one conditional UPDATE: the WHERE clause is the rule, and a claim the rule does not
 * match comes back as no row (build condition 5 on #744).
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export type ClaimStatus =
  'pending' | 'review' | 'verified' | 'rejected' | 'disputed' | 'lapsed' | 'expired';

export interface DueClaim {
  readonly id: string;
  readonly orgId: string;
  readonly domain: string;
  readonly method: 'dns' | 'file';
  readonly status: ClaimStatus;
  /** Lower-case hex of sha256(token): the only form of the token we hold. */
  readonly tokenHashHex: string;
  readonly failCount: number;
  readonly lastCheckedAt: Date | null;
  readonly expiresAt: Date;
  readonly evidence: Record<string, unknown>;
}

type DueRow = {
  id: string;
  org_id: string;
  domain: string;
  method: 'dns' | 'file';
  status: ClaimStatus;
  hash: string;
  fail_count: number;
  last_checked_at: Date | string | null;
  expires_at: Date | string;
  evidence: Record<string, unknown>;
};

const asDate = (v: Date | string): Date => (v instanceof Date ? v : new Date(v));
const ts = (d: Date) => sql`${d.toISOString()}::timestamptz`;

/** How often an unverified claim is looked at while it waits for the owner (minutes). */
export const PENDING_RECHECK_MINUTES = 15;

/**
 * The claims to look at now: unverified ones every {@link PENDING_RECHECK_MINUTES} until they
 * expire (an expired one is returned once, so the worker can close it), and verified or lapsed
 * ones once a day (D5). Oldest check first, so a backlog drains fairly. A `school_contact` claim
 * (campus side, T-836) is settled by a person, not by a domain probe, so it is never listed here.
 */
export async function verifierDueClaims(tx: Tx, now: Date, limit: number): Promise<DueClaim[]> {
  const rows = (
    await tx.execute<DueRow>(sql`
      SELECT id, org_id, domain, method, status, encode(token_hash, 'hex') AS hash,
             fail_count, last_checked_at, expires_at, evidence
        FROM employer_domain_claims
       WHERE method IN ('dns', 'file')
         AND ((status IN ('pending', 'review')
              AND (expires_at <= ${ts(now)}
                   OR last_checked_at IS NULL
                   OR last_checked_at <= ${ts(now)} - make_interval(mins => ${PENDING_RECHECK_MINUTES})))
          OR (status IN ('verified', 'lapsed')
              AND (last_checked_at IS NULL OR last_checked_at <= ${ts(now)} - interval '24 hours')))
       ORDER BY last_checked_at NULLS FIRST, id
       LIMIT ${limit}`)
  ).rows;
  return rows.map((r) => ({
    id: r.id,
    orgId: r.org_id,
    domain: r.domain,
    method: r.method,
    status: r.status,
    tokenHashHex: r.hash,
    failCount: r.fail_count,
    lastCheckedAt: r.last_checked_at === null ? null : asDate(r.last_checked_at),
    expiresAt: asDate(r.expires_at),
    evidence: r.evidence,
  }));
}

export interface DomainContext {
  /** Another organisation holds a verified claim on this domain. */
  readonly verifiedByOther: boolean;
  /** Another organisation has a live, unverified claim on this domain. */
  readonly pendingByOther: boolean;
  /** E3: a live board of a known company whose domain is this one. */
  readonly business: boolean;
}

/** What the rules need to know about the domain besides the claim itself. */
export async function verifierDomainContext(
  tx: Tx,
  claim: { readonly id: string; readonly orgId: string; readonly domain: string },
): Promise<DomainContext> {
  const others = (
    await tx.execute<{ status: ClaimStatus }>(sql`
      SELECT status FROM employer_domain_claims
       WHERE domain = ${claim.domain} AND org_id <> ${claim.orgId}::uuid
         AND side = (SELECT side FROM employer_domain_claims WHERE id = ${claim.id}::uuid)
         AND status IN ('pending', 'review', 'verified', 'disputed')`)
  ).rows;
  const biz = (
    await tx.execute<{ ok: boolean }>(sql`
      SELECT EXISTS (
        SELECT 1 FROM companies c JOIN company_boards b ON b.company_id = c.id
         WHERE c.domain = ${claim.domain} AND b.retired_at IS NULL
           AND b.confirmed_via IS NOT NULL) AS ok`)
  ).rows;
  return {
    verifiedByOther: others.some((o) => o.status === 'verified'),
    pendingByOther: others.some((o) => o.status !== 'verified'),
    business: biz[0]?.ok === true,
  };
}

/** `companies.domain` values for the look-alike check; read once per run. */
export async function verifierKnownDomains(tx: Tx): Promise<string[]> {
  const rows = (
    await tx.execute<{ domain: string }>(
      sql`SELECT DISTINCT domain FROM companies WHERE domain IS NOT NULL`,
    )
  ).rows;
  return rows.map((r) => r.domain);
}

/** One `verification.*` audit row for the organisation; the trace id is the worker's. */
export async function verifierAudit(
  tx: Tx,
  orgId: string,
  action: `verification.${string}`,
  claimId: string,
  traceId: string,
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO employer_audit_events (org_id, action, subject_kind, subject_id, trace_id)
    VALUES (${orgId}::uuid, ${action}, 'domain_claim', ${claimId}, ${traceId})`);
}

/**
 * Set the organisation's status from its claims: `verified` while it holds a verified claim,
 * `lapsed` when it was verified and now holds none. `unverified`, `pending` and `rejected`
 * organisations are left to the claim and admin routes. Called in the same transaction as the
 * claim change, so an organisation is never verified without a verified claim (D6). A student
 * organisation is left alone: a school's affiliation verifies it, never a claim (T-836, design 3.2).
 */
async function syncOrgStatus(tx: Tx, orgId: string): Promise<void> {
  await tx.execute(sql`
    UPDATE employer_orgs o SET verification_status = CASE
        WHEN EXISTS (SELECT 1 FROM employer_domain_claims c WHERE c.org_id = o.id AND c.status = 'verified')
          THEN 'verified' ELSE 'lapsed' END
     WHERE o.id = ${orgId}::uuid
       AND o.kind <> 'student_org'
       AND o.verification_status IN ('verified', 'lapsed', 'pending', 'unverified')
       AND (EXISTS (SELECT 1 FROM employer_domain_claims c WHERE c.org_id = o.id AND c.status = 'verified')
            OR o.verification_status IN ('verified', 'lapsed'))`);
}

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } };
  return (e.code ?? e.cause?.code) === '23505';
}

export type ClaimSettleOutcome = 'pending' | 'review' | 'verified' | 'disputed';

export interface SettleInput {
  readonly claimId: string;
  readonly outcome: ClaimSettleOutcome;
  readonly flags: readonly string[];
  /** Merged into `evidence`: booleans and codes only, no address and no DNS answer (D10). */
  readonly evidence: Record<string, unknown>;
  readonly now: Date;
  readonly traceId: string;
}

/** A Postgres array literal; flag names are lower-case words, so no quoting can be broken. */
function pgTextArray(values: readonly string[]): string {
  if (!values.every((v) => /^[a-z_]+$/.test(v))) throw new Error('flag names are lower-case words');
  return `{${values.join(',')}}`;
}

async function writeOutcome(
  tx: Tx,
  i: SettleInput,
  status: ClaimSettleOutcome,
): Promise<string | null> {
  const res = await tx.execute<{ org_id: string }>(sql`
    UPDATE employer_domain_claims
       SET status = ${status}, flags = ${pgTextArray(i.flags)}::text[],
           evidence = evidence || ${JSON.stringify(i.evidence)}::jsonb,
           last_checked_at = ${ts(i.now)}, fail_count = 0,
           verified_at = CASE WHEN ${status} = 'verified' THEN ${ts(i.now)} ELSE verified_at END
     WHERE id = ${i.claimId}::uuid AND status IN ('pending', 'review')
 RETURNING org_id`);
  return res.rows[0]?.org_id ?? null;
}

/**
 * Record what a check of an unverified claim found. Only `pending` and `review` claims move. A
 * `verified` outcome that meets another verified owner (the unique index) is recorded as
 * `disputed` instead, in the same transaction, so a race cannot produce two owners. Returns the
 * status written, or null when the claim was no longer unverified.
 */
export async function verifierSettleClaim(
  tx: Tx,
  i: SettleInput,
): Promise<ClaimSettleOutcome | null> {
  let status: ClaimSettleOutcome = i.outcome;
  let orgId: string | null;
  if (status !== 'verified') {
    orgId = await writeOutcome(tx, i, status);
  } else {
    try {
      orgId = await tx.transaction(async (sp) => {
        const org = await writeOutcome(sp, i, 'verified');
        if (org !== null) await syncOrgStatus(sp, org);
        return org;
      });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      status = 'disputed';
      orgId = await writeOutcome(tx, i, status);
    }
  }
  if (orgId === null) return null;
  await verifierAudit(tx, orgId, `verification.${status}`, i.claimId, i.traceId);
  return status;
}

/** Close a claim nobody proved in time (D9: 14 days). */
export async function verifierExpireClaim(
  tx: Tx,
  i: { claimId: string; now: Date; traceId: string },
): Promise<boolean> {
  const res = await tx.execute<{ org_id: string }>(sql`
    UPDATE employer_domain_claims SET status = 'expired', last_checked_at = ${ts(i.now)}
     WHERE id = ${i.claimId}::uuid AND status IN ('pending', 'review') AND expires_at <= ${ts(i.now)}
 RETURNING org_id`);
  const orgId = res.rows[0]?.org_id;
  if (orgId === undefined) return false;
  await verifierAudit(tx, orgId, 'verification.expired', i.claimId, i.traceId);
  return true;
}

export interface RecheckInput {
  readonly claimId: string;
  readonly now: Date;
  readonly traceId: string;
}

/** A verified claim passed its daily check: the failure count starts again. */
export async function verifierRecordPass(tx: Tx, i: RecheckInput): Promise<boolean> {
  const res = await tx.execute<{ org_id: string }>(sql`
    UPDATE employer_domain_claims SET fail_count = 0, last_checked_at = ${ts(i.now)}
     WHERE id = ${i.claimId}::uuid AND status = 'verified' RETURNING org_id`);
  const orgId = res.rows[0]?.org_id;
  if (orgId === undefined) return false;
  await verifierAudit(tx, orgId, 'verification.recheck_passed', i.claimId, i.traceId);
  return true;
}

export type FailureResult = 'counted' | 'lapsed' | 'not_counted';

/**
 * A verified claim failed its check. One conditional UPDATE does the whole rule (condition 5):
 * the failure counts only when the last counted check is at least 24 hours old, the third counted
 * failure lapses the claim, and a claim that is not verified, or was checked more recently,
 * matches no row and changes nothing. The organisation's status follows in the same transaction.
 */
export async function verifierRecordFailure(
  tx: Tx,
  i: RecheckInput & { lapseAfter: number; spacingHours: number },
): Promise<FailureResult> {
  const res = await tx.execute<{ org_id: string; status: ClaimStatus }>(sql`
    UPDATE employer_domain_claims
       SET fail_count = fail_count + 1, last_checked_at = ${ts(i.now)},
           status = CASE WHEN fail_count + 1 >= ${i.lapseAfter} THEN 'lapsed' ELSE status END
     WHERE id = ${i.claimId}::uuid AND status = 'verified'
       AND (last_checked_at IS NULL
            OR last_checked_at <= ${ts(i.now)} - make_interval(hours => ${i.spacingHours}))
 RETURNING org_id, status`);
  const row = res.rows[0];
  if (row === undefined) return 'not_counted';
  if (row.status === 'lapsed') {
    await syncOrgStatus(tx, row.org_id);
    await verifierAudit(tx, row.org_id, 'verification.lapsed', i.claimId, i.traceId);
    return 'lapsed';
  }
  await verifierAudit(tx, row.org_id, 'verification.recheck_failed', i.claimId, i.traceId);
  return 'counted';
}

/** The domain changed hands (RDAP shows a new registration): lapse at once, no counting (D5). */
export async function verifierLapseNow(
  tx: Tx,
  i: RecheckInput & { reason: string },
): Promise<boolean> {
  const res = await tx.execute<{ org_id: string }>(sql`
    UPDATE employer_domain_claims
       SET status = 'lapsed', last_checked_at = ${ts(i.now)},
           evidence = evidence || ${JSON.stringify({ lapse: i.reason })}::jsonb
     WHERE id = ${i.claimId}::uuid AND status = 'verified' RETURNING org_id`);
  const orgId = res.rows[0]?.org_id;
  if (orgId === undefined) return false;
  await syncOrgStatus(tx, orgId);
  await verifierAudit(tx, orgId, 'verification.lapsed', i.claimId, i.traceId);
  return true;
}

export type RestoreResult = 'restored' | 'domain_taken' | 'not_restorable';

/**
 * A lapsed claim passes domain control again. It comes back only from `lapsed` and only for the
 * same token (the hash the file or record held equals the stored one), so a new owner of the
 * domain cannot revive it with a token of their own. If another organisation verified the domain
 * in the meantime the unique index refuses and the claim stays lapsed. A claim that lapsed because
 * the registration changed (`evidence.lapse` is set) is never restored here, however old the token
 * and its DNS record: a sold domain keeps both, so the organisation must make a new claim. A restore
 * after ordinary failed checks takes the current registration fingerprint, so the next daily check
 * compares against today's registration, not a stale one.
 */
export async function verifierRestoreClaim(
  tx: Tx,
  i: RecheckInput & { tokenHashHex: string; rdapFingerprint?: string | null },
): Promise<RestoreResult> {
  const refreshed = JSON.stringify(
    i.rdapFingerprint === undefined || i.rdapFingerprint === null
      ? {}
      : { rdapFingerprint: i.rdapFingerprint },
  );
  let orgId: string | undefined;
  try {
    orgId = await tx.transaction(async (sp) => {
      const res = await sp.execute<{ org_id: string }>(sql`
        UPDATE employer_domain_claims
           SET status = 'verified', fail_count = 0, last_checked_at = ${ts(i.now)},
               evidence = evidence || ${refreshed}::jsonb
         WHERE id = ${i.claimId}::uuid AND status = 'lapsed' AND NOT (evidence ? 'lapse')
           AND token_hash = decode(${i.tokenHashHex}, 'hex') RETURNING org_id`);
      const org = res.rows[0]?.org_id;
      if (org !== undefined) await syncOrgStatus(sp, org);
      return org;
    });
  } catch (err) {
    if (isUniqueViolation(err)) return 'domain_taken';
    throw err;
  }
  if (orgId === undefined) return 'not_restorable';
  await verifierAudit(tx, orgId, 'verification.restored', i.claimId, i.traceId);
  return 'restored';
}

/** A lapsed claim failed again: look at it again tomorrow, change nothing else. */
export async function verifierTouchLapsed(tx: Tx, i: RecheckInput): Promise<void> {
  await tx.execute(sql`
    UPDATE employer_domain_claims SET last_checked_at = ${ts(i.now)}
     WHERE id = ${i.claimId}::uuid AND status = 'lapsed'`);
}
