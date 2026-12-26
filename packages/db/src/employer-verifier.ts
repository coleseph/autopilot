/**
 * What the verifier worker writes (T-966 part 2, docs/design/T-966.md D5 and D10). Every function
 * takes a client that is already inside a transaction on the `autopilot_verifier` login, so a claim
 * change, the organisation's status and the audit row commit or roll back together (build condition
 * 5 on #744). The fail count and the 24 h spacing are one conditional UPDATE: two overlapping
 * passes cannot count one day twice.
 */
export interface VerifierQuery {
  query(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
}

export const LAPSE_AFTER_FAILS = 3;

export interface DueClaim {
  readonly id: string;
  readonly orgId: string;
  readonly domain: string;
  readonly method: 'dns' | 'file';
  readonly tokenHash: Buffer;
  readonly status: 'pending' | 'verified' | 'lapsed';
  readonly flags: readonly string[];
  readonly evidence: Readonly<Record<string, unknown>>;
}

interface DueRow {
  id: string;
  org_id: string;
  domain: string;
  method: 'dns' | 'file';
  token_hash: Buffer;
  status: DueClaim['status'];
  flags: string[];
  evidence: Record<string, unknown>;
}

/** Claims to check now: not checked in the last 24 h. Pending claims past their expiry are skipped. */
export async function dueClaims(q: VerifierQuery, limit = 200): Promise<DueClaim[]> {
  const res = await q.query(
    `SELECT id, org_id, domain, method, token_hash, status, flags, evidence
       FROM employer_domain_claims
      WHERE ((status = 'pending' AND expires_at > now()) OR status IN ('verified', 'lapsed'))
        AND (last_checked_at IS NULL OR last_checked_at <= now() - interval '24 hours')
      ORDER BY last_checked_at NULLS FIRST, id
      LIMIT $1`,
    [limit],
  );
  return (res.rows as unknown as DueRow[]).map((r) => ({
    id: r.id,
    orgId: r.org_id,
    domain: r.domain,
    method: r.method,
    tokenHash: r.token_hash,
    status: r.status,
    flags: r.flags,
    evidence: r.evidence,
  }));
}

/** Pending claims whose 14 days are up. Returns the ids that were expired. */
export async function expirePending(q: VerifierQuery): Promise<string[]> {
  const res = await q.query(
    `UPDATE employer_domain_claims SET status = 'expired'
      WHERE status = 'pending' AND expires_at <= now() RETURNING id`,
  );
  return (res.rows as { id: string }[]).map((r) => r.id);
}

export async function audit(
  q: VerifierQuery,
  orgId: string,
  action: `verification.${string}`,
  claimId: string,
  traceId: string,
): Promise<void> {
  await q.query(
    `INSERT INTO employer_audit_events (org_id, action, trace_id, subject_kind, subject_id)
     VALUES ($1, $2, $3, 'claim', $4)`,
    [orgId, action, traceId, claimId],
  );
}

/** Flips the organisation to `lapsed` when it has no verified claim left, in the caller's transaction. */
async function lapseOrgIfNone(q: VerifierQuery, orgId: string): Promise<boolean> {
  const res = await q.query(
    `UPDATE employer_orgs SET verification_status = 'lapsed'
      WHERE id = $1 AND verification_status = 'verified'
        AND NOT EXISTS (SELECT 1 FROM employer_domain_claims WHERE org_id = $1 AND status = 'verified')`,
    [orgId],
  );
  return (res.rowCount ?? 0) > 0;
}

export type RecheckResult = 'ok' | 'failed' | 'lapsed' | 'skipped';

/**
 * A verified claim was checked and its control proof was (or was not) found. A pass resets the fail
 * count. A failure adds one only if the last check was at least 24 h ago, and the third in a row
 * lapses the claim, in the same statement.
 */
export async function recordRecheck(
  q: VerifierQuery,
  claim: DueClaim,
  passed: boolean,
  traceId: string,
): Promise<RecheckResult> {
  const res = await q.query(
    passed
      ? `UPDATE employer_domain_claims SET fail_count = 0, last_checked_at = now()
          WHERE id = $1 AND status = 'verified'
            AND (last_checked_at IS NULL OR last_checked_at <= now() - interval '24 hours')
        RETURNING status, fail_count`
      : `UPDATE employer_domain_claims
            SET fail_count = fail_count + 1, last_checked_at = now(),
                status = CASE WHEN fail_count + 1 >= $2 THEN 'lapsed' ELSE status END
          WHERE id = $1 AND status = 'verified'
            AND (last_checked_at IS NULL OR last_checked_at <= now() - interval '24 hours')
        RETURNING status, fail_count`,
    passed ? [claim.id] : [claim.id, LAPSE_AFTER_FAILS],
  );
  const row = res.rows[0] as { status: string } | undefined;
  if (row === undefined) return 'skipped';
  if (passed) {
    await audit(q, claim.orgId, 'verification.rechecked', claim.id, traceId);
    return 'ok';
  }
  if (row.status === 'lapsed') {
    await lapseOrgIfNone(q, claim.orgId);
    await audit(q, claim.orgId, 'verification.lapsed', claim.id, traceId);
    return 'lapsed';
  }
  await audit(q, claim.orgId, 'verification.recheck_failed', claim.id, traceId);
  return 'failed';
}

/** A changed registrant or creation date lapses a verified claim at once (D5). */
export async function lapseNow(
  q: VerifierQuery,
  claim: DueClaim,
  fingerprint: string,
  traceId: string,
): Promise<boolean> {
  const res = await q.query(
    `UPDATE employer_domain_claims
        SET status = 'lapsed', last_checked_at = now(),
            evidence = evidence || jsonb_build_object('lapse_reason', 'registrant_changed', 'rdap', $2::text)
      WHERE id = $1 AND status = 'verified'`,
    [claim.id, fingerprint],
  );
  if ((res.rowCount ?? 0) === 0) return false;
  await lapseOrgIfNone(q, claim.orgId);
  await audit(q, claim.orgId, 'verification.lapsed', claim.id, traceId);
  return true;
}

/**
 * A lapsed claim whose proof is back on the same token is verified again (D5). Only `lapsed`, only
 * the same token hash, and never after a registrant change: that needs a person. A second
 * organisation having verified the domain in the meantime leaves the claim lapsed.
 */
export async function restore(
  q: VerifierQuery,
  claim: DueClaim,
  traceId: string,
): Promise<boolean> {
  await q.query('SAVEPOINT verifier_restore');
  try {
    const res = await q.query(
      `UPDATE employer_domain_claims
          SET status = 'verified', fail_count = 0, last_checked_at = now()
        WHERE id = $1 AND status = 'lapsed' AND token_hash = $2
          AND COALESCE(evidence->>'lapse_reason', '') <> 'registrant_changed'`,
      [claim.id, claim.tokenHash],
    );
    if ((res.rowCount ?? 0) === 0) {
      await q.query('RELEASE SAVEPOINT verifier_restore');
      return false;
    }
    await q.query(
      `UPDATE employer_orgs SET verification_status = 'verified'
        WHERE id = $1 AND verification_status = 'lapsed'`,
      [claim.orgId],
    );
    await audit(q, claim.orgId, 'verification.restored', claim.id, traceId);
    await q.query('RELEASE SAVEPOINT verifier_restore');
    return true;
  } catch (err) {
    await q.query('ROLLBACK TO SAVEPOINT verifier_restore');
    if ((err as { code?: string }).code === '23505') return false; // another organisation holds it
    throw err;
  }
}

export type FirstCheck = 'verified' | 'review' | 'disputed' | 'pending';

/**
 * The first checks of a pending claim: the control result, any flags the worker found and the
 * outcome the rule list chose. `verified` also sets the organisation's status in the same
 * transaction, so an organisation is never verified without a verified claim.
 */
export async function recordFirstCheck(
  q: VerifierQuery,
  claim: DueClaim,
  outcome: FirstCheck,
  flags: readonly string[],
  evidence: Readonly<Record<string, unknown>>,
  traceId: string,
): Promise<boolean> {
  const verified = outcome === 'verified';
  await q.query('SAVEPOINT verifier_first');
  try {
    const res = await q.query(
      `UPDATE employer_domain_claims
          SET status = $2, flags = $3::text[], evidence = evidence || $4::jsonb,
              last_checked_at = now(),
              verified_at = CASE WHEN $2 = 'verified' THEN now() ELSE verified_at END
        WHERE id = $1 AND status = 'pending'
          AND (last_checked_at IS NULL OR last_checked_at <= now() - interval '24 hours')`,
      [claim.id, outcome, [...flags], JSON.stringify(evidence)],
    );
    if ((res.rowCount ?? 0) === 0) {
      await q.query('RELEASE SAVEPOINT verifier_first');
      return false;
    }
    if (verified) {
      await q.query(
        `UPDATE employer_orgs SET verification_status = 'verified'
          WHERE id = $1 AND verification_status <> 'verified'`,
        [claim.orgId],
      );
    }
    await audit(q, claim.orgId, `verification.${outcome}`, claim.id, traceId);
    await q.query('RELEASE SAVEPOINT verifier_first');
    return true;
  } catch (err) {
    await q.query('ROLLBACK TO SAVEPOINT verifier_first');
    if ((err as { code?: string }).code === '23505') return false;
    throw err;
  }
}

/** True when another organisation already holds a verified claim on this domain (D4). */
export async function domainVerifiedByOther(
  q: VerifierQuery,
  orgId: string,
  domain: string,
): Promise<boolean> {
  const res = await q.query(
    `SELECT 1 FROM employer_domain_claims WHERE domain = $1 AND status = 'verified' AND org_id <> $2 LIMIT 1`,
    [domain, orgId],
  );
  return res.rows.length > 0;
}

/** Records a pending claim's check with no proof yet: only the time moves. */
export async function touchPending(q: VerifierQuery, claim: DueClaim): Promise<void> {
  await q.query(
    `UPDATE employer_domain_claims SET last_checked_at = now()
      WHERE id = $1 AND status = 'pending'`,
    [claim.id],
  );
}
