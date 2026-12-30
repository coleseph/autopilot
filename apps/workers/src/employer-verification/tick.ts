/**
 * The verifier tick (T-966 part 2, docs/design/T-966.md D2 to D5, D7, D10). Looks at every claim
 * that is due, checks control of the domain (E2) and the business record (E3), reads RDAP, and
 * writes the outcome through the verifier store. All network I/O happens outside a transaction;
 * each write is one short transaction as `autopilot_verifier`, so a slow domain never holds a
 * connection and one claim failing never rolls back another.
 *
 * E1 (the work e-mail) is judged when the claim is made, because the verifier holds no grant on
 * employer users: the claim route (part 3) stores `evidence.workEmail` as the result code of
 * `checkWorkEmail`, and this tick only reads it.
 */
import { z } from 'zod';
import {
  judgeClaim,
  LAPSE_AFTER_FAILURES,
  FAILURE_SPACING_HOURS,
  type WorkEmailResult,
} from '@autopilot/core';
import {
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
  type DueClaim,
  type Tx,
} from '@autopilot/db';
import {
  checkDnsControl,
  checkFileControl,
  type ControlResult,
  type FileFetcherFor,
  type ResolveTxt,
} from './control.js';
import type { RdapLookup } from './rdap.js';

export interface VerifierPorts {
  readonly now: () => Date;
  /** The worker's current trace id, stamped on every audit row (D10). */
  readonly traceId: () => string;
  /** One transaction as `autopilot_verifier` (`withVerifierTx`). */
  readonly withTx: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
  readonly resolveTxt: ResolveTxt;
  readonly fileFetcherFor: FileFetcherFor;
  readonly rdap: RdapLookup;
}

export interface TickSummary {
  readonly examined: number;
  readonly verified: number;
  readonly review: number;
  readonly pending: number;
  readonly disputed: number;
  readonly expired: number;
  readonly passed: number;
  readonly failed: number;
  readonly lapsed: number;
  readonly restored: number;
  readonly errors: number;
}

const WorkEmailCode = z.enum([
  'ok',
  'email_not_verified',
  'malformed',
  'free_mail',
  'wrong_domain',
]);
const StoredEvidence = z.object({
  workEmail: WorkEmailCode.optional(),
  rdapFingerprint: z.string().optional(),
});

function storedEmail(claim: DueClaim): WorkEmailResult {
  const parsed = StoredEvidence.safeParse(claim.evidence);
  // Unknown never means safe: a claim with no stored E1 result counts as a wrong domain.
  return parsed.success ? (parsed.data.workEmail ?? 'wrong_domain') : 'wrong_domain';
}

function storedFingerprint(claim: DueClaim): string | null {
  const parsed = StoredEvidence.safeParse(claim.evidence);
  return parsed.success ? (parsed.data.rdapFingerprint ?? null) : null;
}

function control(ports: VerifierPorts, claim: DueClaim): Promise<ControlResult> {
  return claim.method === 'dns'
    ? checkDnsControl(claim.domain, claim.tokenHashHex, ports.resolveTxt)
    : checkFileControl(claim.domain, claim.tokenHashHex, ports.fileFetcherFor);
}

type Counter = Record<Exclude<keyof TickSummary, 'examined'>, number>;

/** A claim waiting for its owner (pending or in review): gather the facts and decide (D2, D3). */
async function checkUnverified(
  ports: VerifierPorts,
  claim: DueClaim,
  known: readonly string[],
  c: Counter,
): Promise<void> {
  const now = ports.now();
  const ctl = await control(ports, claim);
  const rdap = await ports.rdap(claim.domain);
  const outcome = await ports.withTx(async (tx) => {
    const ctx = await verifierDomainContext(tx, claim);
    const verdict = judgeClaim(
      {
        domain: claim.domain,
        workEmail: storedEmail(claim),
        control: ctl.passed,
        business: ctx.business,
        rdap: rdap === null ? null : { registeredAt: rdap.registeredAt },
        knownDomains: known,
        verifiedByOther: ctx.verifiedByOther,
        pendingByOther: ctx.pendingByOther,
      },
      now,
    );
    return verifierSettleClaim(tx, {
      claimId: claim.id,
      outcome: verdict.outcome,
      flags: verdict.flags,
      evidence: {
        control: verdict.evidence.control,
        business: verdict.evidence.business,
        controlCode: ctl.code,
        rdap: rdap === null ? 'unavailable' : 'ok',
        ...(rdap === null ? {} : { rdapFingerprint: rdap.fingerprint }),
      },
      now,
      traceId: ports.traceId(),
    });
  });
  if (outcome !== null) c[outcome] += 1;
}

/** A verified claim's daily re-check (D5): a changed registration lapses it, a missing token counts. */
async function recheckVerified(ports: VerifierPorts, claim: DueClaim, c: Counter): Promise<void> {
  const now = ports.now();
  const traceId = ports.traceId();
  const ctl = await control(ports, claim);
  const rdap = await ports.rdap(claim.domain);
  const before = storedFingerprint(claim);
  if (rdap !== null && before !== null && rdap.fingerprint !== before) {
    const done = await ports.withTx((tx) =>
      verifierLapseNow(tx, { claimId: claim.id, now, traceId, reason: 'rdap_changed' }),
    );
    if (done) c.lapsed += 1;
    return;
  }
  if (ctl.passed) {
    const done = await ports.withTx((tx) =>
      verifierRecordPass(tx, { claimId: claim.id, now, traceId }),
    );
    if (done) c.passed += 1;
    return;
  }
  const result = await ports.withTx((tx) =>
    verifierRecordFailure(tx, {
      claimId: claim.id,
      now,
      traceId,
      lapseAfter: LAPSE_AFTER_FAILURES,
      spacingHours: FAILURE_SPACING_HOURS,
    }),
  );
  if (result === 'lapsed') c.lapsed += 1;
  else if (result === 'counted') c.failed += 1;
}

/** A lapsed claim: it comes back only when the same token is found again, and never after a registration change. */
async function recheckLapsed(ports: VerifierPorts, claim: DueClaim, c: Counter): Promise<void> {
  const now = ports.now();
  const traceId = ports.traceId();
  const ctl = await control(ports, claim);
  if (!ctl.passed) {
    await ports.withTx((tx) => verifierTouchLapsed(tx, { claimId: claim.id, now, traceId }));
    return;
  }
  const rdap = await ports.rdap(claim.domain);
  const result = await ports.withTx((tx) =>
    verifierRestoreClaim(tx, {
      claimId: claim.id,
      now,
      traceId,
      tokenHashHex: claim.tokenHashHex,
      rdapFingerprint: rdap?.fingerprint ?? null,
    }),
  );
  if (result === 'restored') c.restored += 1;
}

async function checkOne(
  ports: VerifierPorts,
  claim: DueClaim,
  known: readonly string[],
  c: Counter,
): Promise<void> {
  const now = ports.now();
  if (claim.status === 'verified') return recheckVerified(ports, claim, c);
  if (claim.status === 'lapsed') return recheckLapsed(ports, claim, c);
  if (claim.expiresAt.getTime() <= now.getTime()) {
    const done = await ports.withTx((tx) =>
      verifierExpireClaim(tx, { claimId: claim.id, now, traceId: ports.traceId() }),
    );
    if (done) c.expired += 1;
    return;
  }
  return checkUnverified(ports, claim, known, c);
}

/** Look at every due claim once. A claim that throws is counted and skipped, never retried in a loop. */
export async function runVerifierTick(
  ports: VerifierPorts,
  options: { readonly limit?: number } = {},
): Promise<TickSummary> {
  const c: Counter = {
    verified: 0,
    review: 0,
    pending: 0,
    disputed: 0,
    expired: 0,
    passed: 0,
    failed: 0,
    lapsed: 0,
    restored: 0,
    errors: 0,
  };
  const { due, known } = await ports.withTx(async (tx) => ({
    due: await verifierDueClaims(tx, ports.now(), options.limit ?? 50),
    known: await verifierKnownDomains(tx),
  }));
  for (const claim of due) {
    try {
      await checkOne(ports, claim, known, c);
    } catch {
      c.errors += 1;
    }
  }
  return { examined: due.length, ...c };
}
