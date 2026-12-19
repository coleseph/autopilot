/**
 * Company brief checks (T-601 design §7.3, AC 2). Pure. Each claim must cite at least one source
 * that was sent, and its numbers, names and posting terms must appear in a cited source (the T-401
 * claim checks with the sources standing in for facts). Claims that name a person, carry a link or
 * an email address, or name the user are dropped. No retry: a brief with fewer than two surviving
 * claims is `thin` and not shown.
 */
import { checkClaim } from '../provenance/claims.js';
import type { CitableFact, ProvenanceIssue } from '../provenance/types.js';

export const BRIEF_TOPICS = ['product', 'team', 'stack', 'mission', 'hiring', 'other'] as const;
export type BriefTopic = (typeof BRIEF_TOPICS)[number];

export interface BriefSource {
  /** `s1`..`s6`. */
  readonly id: string;
  readonly kind: 'posting' | 'company';
  readonly text: string;
}

export interface DraftBriefClaim {
  readonly text: string;
  readonly sourceIds: readonly string[];
  readonly topic: BriefTopic;
}

export interface BriefClaim {
  readonly text: string;
  readonly sourceIds: readonly string[];
  readonly topic: BriefTopic;
}

export interface BriefCheckContext {
  readonly sources: readonly BriefSource[];
  readonly postingTerms: readonly string[];
  /** The user's own name parts: a claim that names the user is dropped. */
  readonly userNameParts: readonly string[];
}

export type BriefStatus = 'ready' | 'thin';

export interface BriefCheckResult {
  readonly status: BriefStatus;
  readonly claims: readonly BriefClaim[];
  readonly issues: readonly ProvenanceIssue[];
}

export const BRIEF_LIMITS = { claims: 8, minClaims: 2, claimChars: 240 } as const;

const LINK = /(?:https?:\/\/|www\.|@)/iu;
const PHONE = /\+?\d[\d ().-]{7,}\d/u;
const HONORIFIC = /(?<![\p{L}])(?:mr|mrs|ms|mx|dr|prof)\.?\s+\p{Lu}/iu;
/** A role word next to a capitalised name ("CEO Jane Doe", "Jane Doe, our VP"). */
const ROLE_WORDS =
  '(?:ceo|cto|cfo|coo|founder|co-founder|vp|director|head of [a-z]+|manager|recruiter)';
const NAMED_ROLE = new RegExp(
  `(?:${ROLE_WORDS},?\\s+\\p{Lu}\\p{Ll}+\\s+\\p{Lu}\\p{Ll}+)|(?:\\p{Lu}\\p{Ll}+\\s+\\p{Lu}\\p{Ll}+,?\\s+(?:the\\s+|our\\s+|its\\s+)?${ROLE_WORDS})`,
  'iu',
);

function personIssue(text: string, userNameParts: readonly string[]): string | null {
  if (LINK.test(text)) return 'link';
  if (PHONE.test(text)) return 'phone';
  if (HONORIFIC.test(text)) return 'person';
  if (NAMED_ROLE.test(text)) return 'person';
  const words = new Set(text.toLowerCase().split(/[^\p{L}]+/u));
  if (userNameParts.some((p) => p.length > 1 && words.has(p.toLowerCase()))) return 'user_name';
  return null;
}

/** Checks the model's claims against the sources it was given (AC 2). */
export function checkBrief(
  claims: readonly DraftBriefClaim[],
  ctx: BriefCheckContext,
): BriefCheckResult {
  const sources = new Map<string, CitableFact>(
    ctx.sources.map((s) => [s.id, { id: s.id, itemId: 'brief', text: s.text }]),
  );
  const issues: ProvenanceIssue[] = [];
  const kept: BriefClaim[] = [];
  claims.slice(0, BRIEF_LIMITS.claims).forEach((c, i) => {
    const path = `claims[${String(i)}]`;
    const text = c.text.trim();
    const ids = [...new Set(c.sourceIds)];
    if (ids.length === 0) {
      issues.push({ code: 'uncited', severity: 'block', path });
      return;
    }
    if (text.length > BRIEF_LIMITS.claimChars) {
      issues.push({ code: 'too_long', severity: 'block', path });
      return;
    }
    const person = personIssue(text, ctx.userNameParts);
    if (person !== null) {
      issues.push({ code: 'unsupported_claim', severity: 'block', path, detail: person });
      return;
    }
    const found = checkClaim({ text, factIds: ids }, sources, {
      path,
      itemId: 'brief',
      postingTerms: ctx.postingTerms,
      bannedPhrases: [],
    });
    issues.push(...found);
    if (found.some((x) => x.severity === 'block')) return;
    kept.push({ text, sourceIds: ids.sort(), topic: c.topic });
  });
  const status: BriefStatus = kept.length >= BRIEF_LIMITS.minClaims ? 'ready' : 'thin';
  return { status, claims: status === 'ready' ? kept : [], issues };
}
