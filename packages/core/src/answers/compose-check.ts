/**
 * Validation of a composed free-text answer (T-404 section 6.2). Pure. An `experience` sentence is
 * checked as a claim against the facts it cites; a `context` sentence says something about the
 * company or role only, so it may cite no facts and is checked against the posting instead.
 */
import { findBannedPhrases } from '../voice/banned.js';
import {
  checkClaim,
  checkEntities,
  checkNumbers,
  claimGroupsIn,
  type Add,
} from '../provenance/claims.js';
import type { CitableFact, ProvenanceIssue, VoiceRules } from '../provenance/types.js';
import { withinLimit } from './length.js';
import type { LengthLimit } from './types.js';

export interface PostingContext {
  readonly company: string;
  readonly title: string;
  readonly summary: string;
  readonly terms: readonly string[];
}

export interface ComposedSentence {
  readonly text: string;
  readonly kind: 'experience' | 'context';
  readonly factIds: readonly string[];
}

export interface ComposeCheckContext {
  readonly facts: readonly CitableFact[];
  /** Null when the policy context is `facts` (no context sentences are then allowed). */
  readonly posting: PostingContext | null;
  readonly bannedPhrases: readonly string[];
  readonly voice?: VoiceRules | null;
  readonly limit: LengthLimit;
}

export type ComposeFailure = 'no_experience' | 'too_long' | 'declined';

export interface ComposeResult {
  readonly ok: boolean;
  readonly failure: ComposeFailure | null;
  /** Sentences that passed on their own, before the balance and length rules (for a suggestion). */
  readonly passing: readonly ComposedSentence[];
  /** The passing sentences, in order, that fit the limit. */
  readonly sentences: readonly ComposedSentence[];
  readonly text: string;
  /** Union of the passing experience sentences' fact ids. */
  readonly factIds: readonly string[];
  /** Codes and paths only, never sentence text. */
  readonly issues: readonly ProvenanceIssue[];
  /** Paths of sentences dropped (failing, or trimmed for length or balance). */
  readonly dropped: readonly string[];
}

export function checkContextSentence(
  text: string,
  posting: PostingContext | null,
  opts: { path: string; bannedPhrases: readonly string[] },
): ProvenanceIssue[] {
  const issues: ProvenanceIssue[] = [];
  const add: Add = (code, severity, detail) => {
    issues.push(
      detail === undefined
        ? { code, severity, path: opts.path }
        : { code, severity, path: opts.path, detail },
    );
  };
  const t = text.trim();
  if (t === '') {
    add('empty', 'block');
    return issues;
  }
  if (posting === null) {
    add('unsupported_claim', 'block', 'no_posting');
    return issues;
  }
  const support = [posting.company, posting.title, posting.summary, ...posting.terms].join('\n');
  checkNumbers(t, [], support, add);
  checkEntities(
    t,
    support,
    [...posting.terms, posting.company, posting.title].flatMap((e) => e.split(/\s+/u)),
    add,
  );
  // A context sentence that asserts scope is a claim about the user in disguise.
  for (const g of claimGroupsIn(t)) add('unsupported_claim', 'block', g);
  for (const p of findBannedPhrases(t, opts.bannedPhrases)) add('banned_phrase', 'block', p);
  return issues;
}

const blocks = (issues: readonly ProvenanceIssue[]): boolean =>
  issues.some((i) => i.severity === 'block');

export function checkComposedAnswer(
  sentences: readonly ComposedSentence[],
  declined: boolean,
  ctx: ComposeCheckContext,
): ComposeResult {
  const empty = (
    failure: ComposeFailure,
    issues: ProvenanceIssue[] = [],
    dropped: string[] = [],
    passing: readonly ComposedSentence[] = [],
  ): ComposeResult => ({
    ok: false,
    failure,
    sentences: [],
    text: '',
    factIds: [],
    issues,
    dropped,
    passing,
  });
  if (declined) return empty('declined');

  const facts = new Map(ctx.facts.map((f) => [f.id, f]));
  const allowed = ctx.posting === null ? [] : [ctx.posting.company, ctx.posting.title];
  const issues: ProvenanceIssue[] = [];
  const dropped: string[] = [];
  let kept: ComposedSentence[] = [];
  sentences.forEach((s, i) => {
    const path = `sentences[${String(i)}]`;
    const found =
      s.kind === 'experience'
        ? checkClaim({ text: s.text, factIds: s.factIds }, facts, {
            path,
            postingTerms: ctx.posting?.terms ?? [],
            bannedPhrases: ctx.bannedPhrases,
            voice: ctx.voice ?? null,
            allowedEntities: allowed,
          })
        : s.factIds.length > 0
          ? [
              {
                code: 'unsupported_claim' as const,
                severity: 'block' as const,
                path,
                detail: 'context_cites_facts',
              },
            ]
          : checkContextSentence(s.text, ctx.posting, { path, bannedPhrases: ctx.bannedPhrases });
    issues.push(...found);
    if (blocks(found)) dropped.push(path);
    else kept.push(s);
  });

  const passing = kept.slice();
  const experience = (xs: readonly ComposedSentence[]): number =>
    xs.filter((s) => s.kind === 'experience').length;
  // Context sentences may be at most half of the answer: drop trailing ones until that holds.
  while (kept.length > 0 && kept.length - experience(kept) > experience(kept)) {
    const idx = kept.map((s) => s.kind).lastIndexOf('context');
    kept = kept.filter((_, k) => k !== idx);
    dropped.push('context_balance');
  }
  // Over the limit: drop whole sentences from the end, never cut mid-sentence.
  const join = (xs: readonly ComposedSentence[]): string => xs.map((s) => s.text.trim()).join(' ');
  let fitted = false;
  while (kept.length > 0) {
    if (withinLimit(join(kept), ctx.limit)) {
      fitted = true;
      break;
    }
    kept = kept.slice(0, -1);
    dropped.push('length');
  }
  if (experience(kept) === 0)
    return empty(
      sentences.length > 0 && !fitted && dropped.includes('length') ? 'too_long' : 'no_experience',
      issues,
      dropped,
      passing,
    );

  const factIds = [
    ...new Set(kept.filter((s) => s.kind === 'experience').flatMap((s) => s.factIds)),
  ];
  return {
    ok: true,
    failure: null,
    sentences: kept,
    text: join(kept),
    factIds,
    issues,
    dropped,
    passing,
  };
}
