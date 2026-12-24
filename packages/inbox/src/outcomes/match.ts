/**
 * T-728 email outcomes (docs/design/T-728-email-outcomes.md): which application, if any, one
 * classified employer email moves. Pure and deterministic: no model call, no I/O. The From display
 * name and the subject are read here and never returned or stored (D-16).
 *
 * The rules, all of which must hold for a move:
 * - the category maps to an event (E1);
 * - the sender passed the archive bar: authenticated, a trusted ATS domain, no lookalike or
 *   unauthenticated-ATS signal, confidence at THRESHOLDS.archive or more, a real method (E2);
 * - the sender's ATS vendor is one we apply through and equals the application's ATS (E3);
 * - the From display name names exactly one candidate's company, as a whole-token sequence, and the
 *   subject names no other candidate company (condition 1: a conflict is no match);
 * - exactly one candidate application has that company and vendor (E9).
 */
import type { ApplicationEvent } from '@autopilot/contracts';
import type { EmailClassification } from '../classifier/classify.js';
import { hostMatches } from '../classifier/domains.js';
import { THRESHOLDS } from '../classifier/policy.js';

/** E1: the only categories that move an application, and the event each fires. */
export const OUTCOME_EVENTS = {
  auto_ack: 'acknowledge',
  assessment_action: 'assessment_received',
  interview_scheduling: 'interview_requested',
  rejection: 'rejected',
} as const satisfies Partial<Record<EmailClassification['category'], ApplicationEvent>>;

/** Sender domains per ATS vendor we apply through (a subset of ATS_SENDER_DOMAINS). */
export const VENDOR_SENDER_DOMAINS: Readonly<Record<string, readonly string[]>> = {
  greenhouse: ['greenhouse.io', 'greenhouse-mail.io'],
  lever: ['lever.co', 'hire.lever.co'],
  ashby: ['ashbyhq.com'],
};

export interface OutcomeCandidateInput {
  readonly applicationId: string;
  readonly ats: string;
  /** The company's normalized name (packages/db listOutcomeCandidates). */
  readonly company: string;
}

export interface OutcomeHeaders {
  /** The display-name part of From ("Acme Hiring Team"), empty when there is none. */
  readonly fromName: string;
  readonly subject: string;
}

export type OutcomeNoMatch =
  | 'not_an_outcome'
  | 'untrusted_sender'
  | 'low_confidence'
  | 'unsupported_vendor'
  | 'no_candidate'
  | 'ambiguous'
  | 'company_conflict';

export type OutcomeMatch =
  | {
      readonly kind: 'transition';
      readonly applicationId: string;
      readonly event: (typeof OUTCOME_EVENTS)[keyof typeof OUTCOME_EVENTS];
    }
  | { readonly kind: 'none'; readonly why: OutcomeNoMatch; readonly candidates: number };

const none = (why: OutcomeNoMatch, candidates = 0): OutcomeMatch => ({
  kind: 'none',
  why,
  candidates,
});

/** Lowercase, accents folded, every run of non-alphanumerics one space, padded for token search. */
export function tokens(text: string): string {
  const folded = text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  return ` ${folded} `;
}

/** True when `company` appears in `text` as a whole-token sequence ("acme" in "Acme, Inc."). */
export function namesCompany(text: string, company: string): boolean {
  const c = tokens(company);
  return c.trim() !== '' && tokens(text).includes(c);
}

/** The display-name part of a From header ("Acme Hiring" <a@b>), unquoted; '' when there is none. */
export function displayNameOf(from: string): string {
  const open = from.lastIndexOf('<');
  if (open <= 0) return '';
  return from.slice(0, open).trim().replace(/^"|"$/g, '').trim();
}

export function vendorOf(senderDomain: string | null): string | null {
  if (senderDomain === null) return null;
  for (const [vendor, domains] of Object.entries(VENDOR_SENDER_DOMAINS))
    if (hostMatches(senderDomain, domains)) return vendor;
  return null;
}

export function matchOutcome(
  cls: EmailClassification,
  headers: OutcomeHeaders,
  candidates: readonly OutcomeCandidateInput[],
): OutcomeMatch {
  if (!(cls.category in OUTCOME_EVENTS)) return none('not_an_outcome');
  const event = OUTCOME_EVENTS[cls.category as keyof typeof OUTCOME_EVENTS];
  if (
    !cls.authenticated ||
    !cls.trustedAts ||
    cls.signals.includes('ats_lookalike') ||
    cls.signals.includes('ats_unauthenticated')
  )
    return none('untrusted_sender');
  if (cls.method === 'none' || cls.confidence < THRESHOLDS.archive) return none('low_confidence');
  const vendor = vendorOf(cls.senderDomain);
  if (vendor === null) return none('unsupported_vendor');

  const sameVendor = candidates.filter((c) => c.ats === vendor);
  const companies = [...new Set(sameVendor.map((c) => c.company))];
  const named = companies.filter((c) => namesCompany(headers.fromName, c));
  if (named.length === 0) return none('no_candidate');
  if (named.length > 1) return none('ambiguous', named.length);
  const target = named[0] ?? '';
  // Condition 1: the subject naming another of the user's companies is a conflict, not a tiebreak.
  const otherInSubject = companies.some(
    (c) => c !== target && !namesCompany(target, c) && namesCompany(headers.subject, c),
  );
  if (otherInSubject) return none('company_conflict');
  const apps = sameVendor.filter((c) => c.company === target);
  if (apps.length !== 1) return none('ambiguous', apps.length);
  const only = apps[0];
  if (only === undefined) return none('no_candidate');
  return { kind: 'transition', applicationId: only.applicationId, event };
}
