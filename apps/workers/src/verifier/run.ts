/**
 * The verifier pass (T-966 part 2): checks every claim that is due, applies the result through the
 * conditional writes in `@autopilot/db`, and audits it. It runs as `autopilot_verifier_login`, which
 * holds no employer or candidate grant. One claim's failure never stops the pass.
 */
import {
  audit,
  dueClaims,
  domainVerifiedByOther,
  expirePending,
  lapseNow,
  recordFirstCheck,
  recordRecheck,
  restore,
  touchPending,
  type DueClaim,
  type VerifierQuery,
} from '@autopilot/db';
import { decideClaim, isFreeMailDomain, isLookAlike, type ClaimFlag } from '@autopilot/core';
import type { Fetcher } from '@autopilot/sources';
import {
  checkDns,
  checkFile,
  type ControlResult,
  type TxtResolver,
  createControlFetcher,
  type ControlFetcherOptions,
} from './control.js';
import { lookupRdap, type RdapFacts } from './rdap.js';

export interface VerifierDeps {
  /** Runs `fn` in one transaction on the verifier login. */
  readonly transaction: <T>(fn: (q: VerifierQuery) => Promise<T>) => Promise<T>;
  readonly txt: TxtResolver;
  readonly fetch: ControlFetcherOptions;
  /** The fetcher for RDAP: the bootstrap hosts only. */
  readonly rdapFetcher: Fetcher;
  /** Known company domains for the look-alike rule. */
  readonly knownDomains: () => Promise<readonly string[]>;
  readonly traceId: string;
  readonly now?: () => Date;
  readonly signal?: AbortSignal;
}

export interface VerifierSummary {
  readonly checked: number;
  readonly verified: number;
  readonly lapsed: number;
  readonly restored: number;
  readonly expired: number;
}

async function control(claim: DueClaim, deps: VerifierDeps): Promise<ControlResult> {
  return claim.method === 'dns'
    ? checkDns(claim.domain, claim.tokenHash, deps.txt)
    : checkFile(
        claim.domain,
        claim.tokenHash,
        createControlFetcher(claim.domain, deps.fetch),
        deps.signal,
      );
}

function flagsFor(claim: DueClaim, rdap: RdapFacts | null, known: readonly string[]): ClaimFlag[] {
  const out = new Set(claim.flags as readonly ClaimFlag[]);
  if (rdap === null || rdap.isNew) out.add('new_domain');
  if (isLookAlike(claim.domain, { known })) out.add('look_alike');
  const email = claim.evidence['emailDomain'];
  if (typeof email === 'string' && isFreeMailDomain(email)) out.add('free_mail');
  return [...out];
}

const flagBool = (v: unknown): boolean => v === true;

async function firstCheck(claim: DueClaim, deps: VerifierDeps, now: Date): Promise<boolean> {
  const result = await control(claim, deps);
  if (result !== 'pass') {
    if (result === 'fail') await deps.transaction((q) => touchPending(q, claim));
    return false;
  }
  const rdap = await lookupRdap(claim.domain, deps.rdapFetcher, now, deps.signal);
  const known = await deps.knownDomains();
  return deps.transaction(async (q) => {
    const flags = flagsFor(claim, rdap, known);
    const evidence = {
      workEmail: flagBool(claim.evidence['workEmail']),
      control: true,
      business: flagBool(claim.evidence['business']),
    };
    if (!evidence.business) flags.push('no_business_record');
    const other = await domainVerifiedByOther(q, claim.orgId, claim.domain);
    if (other) flags.push('already_claimed');
    const outcome = decideClaim({
      evidence,
      flags: [...new Set(flags)],
      domainVerifiedByOther: other,
    });
    return recordFirstCheck(
      q,
      claim,
      outcome,
      [...new Set(flags)],
      { ...evidence, ...(rdap === null ? {} : { rdap: rdap.fingerprint }) },
      deps.traceId,
    );
  });
}

async function recheck(
  claim: DueClaim,
  deps: VerifierDeps,
  now: Date,
): Promise<'lapsed' | 'other'> {
  const result = await control(claim, deps);
  if (result === 'unavailable') return 'other';
  const rdap = await lookupRdap(claim.domain, deps.rdapFetcher, now, deps.signal);
  const before = claim.evidence['rdap'];
  const changed = rdap !== null && typeof before === 'string' && before !== rdap.fingerprint;
  return deps.transaction(async (q) => {
    if (changed && (await lapseNow(q, claim, rdap.fingerprint, deps.traceId))) return 'lapsed';
    return (await recordRecheck(q, claim, result === 'pass', deps.traceId)) === 'lapsed'
      ? 'lapsed'
      : 'other';
  });
}

export async function runVerifier(deps: VerifierDeps): Promise<VerifierSummary> {
  const now = (deps.now ?? (() => new Date()))();
  const expired = await deps.transaction(async (q) => {
    const ids = await expirePending(q);
    for (const id of ids) {
      const org = await q.query('SELECT org_id FROM employer_domain_claims WHERE id = $1', [id]);
      const orgId = (org.rows[0] as { org_id: string } | undefined)?.org_id;
      if (orgId !== undefined) await audit(q, orgId, 'verification.expired', id, deps.traceId);
    }
    return ids.length;
  });
  const due = await deps.transaction((q) => dueClaims(q));
  let verified = 0;
  let lapsed = 0;
  let restored = 0;
  for (const claim of due) {
    if (deps.signal?.aborted === true) break;
    try {
      if (claim.status === 'pending') {
        if (await firstCheck(claim, deps, now)) verified += 1;
      } else if (claim.status === 'verified') {
        if ((await recheck(claim, deps, now)) === 'lapsed') lapsed += 1;
      } else if ((await control(claim, deps)) === 'pass') {
        if (await deps.transaction((q) => restore(q, claim, deps.traceId))) restored += 1;
      }
    } catch {
      // One claim's error is not the pass's: it is checked again tomorrow.
    }
  }
  return { checked: due.length, verified, lapsed, restored, expired };
}
