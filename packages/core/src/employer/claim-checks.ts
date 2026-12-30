/**
 * The judgement half of the verifier worker (T-966 part 2, build conditions 3 and 5 on #744).
 * Pure: the worker gathers facts (a DNS answer, a fetched file, an RDAP record, crawled boards)
 * and this file turns them into evidence, flags and a verdict, so every rule is a table row in a
 * test. Domains are registrable domains in lower case and A-label form (D1).
 */
import { decideClaim, isFreeMailDomain, isLookAlike, type ClaimFlag } from './verification.js';
import type { ClaimEvidence, ClaimOutcome } from './verification.js';

/** Three failed re-checks, at least this far apart, lapse a verified claim (D5). */
export const LAPSE_AFTER_FAILURES = 3;
export const FAILURE_SPACING_HOURS = 24;
/** A domain registered more recently than this is `new_domain` (D3). */
export const NEW_DOMAIN_DAYS = 180;

export type WorkEmailResult =
  'ok' | 'email_not_verified' | 'malformed' | 'free_mail' | 'wrong_domain';

export interface WorkEmailInput {
  readonly email: string;
  /** The identity provider's `email_verified`; anything but `true` fails (condition 3). */
  readonly emailVerified: boolean;
}

/** `onDomain(host, domain)`: the host is the domain or a subdomain at a label boundary, after IDNA. */
export type OnDomain = (host: string, domain: string) => boolean;

/**
 * E1 (D2), strict. The provider must call the address verified; the part after the last `@` must
 * be a host on the claimed domain by whole labels (`evilacme.com` is not on `acme.com`); a free or
 * disposable mail domain never counts, even when the claimed domain is that domain.
 */
export function checkWorkEmail(
  input: WorkEmailInput,
  claimedDomain: string,
  onDomain: OnDomain,
): WorkEmailResult {
  // Strict: only the boolean `true` counts, never a truthy string from a loose parse.
  if (!Object.is(input.emailVerified, true)) return 'email_not_verified';
  const at = input.email.lastIndexOf('@');
  const local = input.email.slice(0, at);
  const host = input.email.slice(at + 1).toLowerCase();
  if (at < 1 || /[\s@]/.test(local) || host === '' || /[\s@]/.test(host)) return 'malformed';
  if (isFreeMailDomain(host)) return 'free_mail';
  return onDomain(host, claimedDomain) ? 'ok' : 'wrong_domain';
}

/** What RDAP told us, reduced to what the rules use. `null` means it could not be read. */
export interface RdapFacts {
  /** Registration date; null when the record has none. */
  readonly registeredAt: Date | null;
}

/** A missing or unreadable record is a flag, not a pass: unknown never means safe (D3). */
export function isNewDomain(rdap: RdapFacts | null, now: Date): boolean {
  if (rdap === null || rdap.registeredAt === null) return true;
  const ageMs = now.getTime() - rdap.registeredAt.getTime();
  return ageMs < NEW_DOMAIN_DAYS * 86_400_000;
}

export interface ClaimFacts {
  readonly domain: string;
  readonly workEmail: WorkEmailResult;
  readonly control: boolean;
  /** E3: a crawled job on a known board names this domain, or a board links to it. */
  readonly business: boolean;
  readonly rdap: RdapFacts | null;
  /** `companies.domain` values the look-alike check compares with. */
  readonly knownDomains: readonly string[];
  /** Another organisation holds a verified claim on the domain. */
  readonly verifiedByOther: boolean;
  /** Another organisation has a live, unverified claim on the domain. */
  readonly pendingByOther: boolean;
}

export interface ClaimVerdict {
  readonly outcome: ClaimOutcome;
  readonly flags: readonly ClaimFlag[];
  readonly evidence: ClaimEvidence;
}

/** Raise every flag that applies (D3), then ask `decideClaim`; a flag never rejects. */
export function judgeClaim(facts: ClaimFacts, now: Date): ClaimVerdict {
  const flags: ClaimFlag[] = [];
  if (facts.workEmail === 'free_mail') flags.push('free_mail');
  if (isLookAlike(facts.domain, { known: facts.knownDomains })) flags.push('look_alike');
  if (isNewDomain(facts.rdap, now)) flags.push('new_domain');
  if (!facts.business) flags.push('no_business_record');
  if (facts.verifiedByOther || facts.pendingByOther) flags.push('already_claimed');
  const evidence: ClaimEvidence = {
    workEmail: facts.workEmail === 'ok',
    control: facts.control,
    business: facts.business,
  };
  const outcome = decideClaim({ evidence, flags, domainVerifiedByOther: facts.verifiedByOther });
  return { outcome, flags, evidence };
}
