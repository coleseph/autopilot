/**
 * Cover letter assembly (T-403). The model writes only the body, as paragraphs of sentences that
 * each declare what supports them. Every sentence goes through the same provenance checks as a
 * composed form answer (`checkComposedAnswer`): an experience sentence must be backed by the facts
 * it cites, a context sentence only by the posting. The greeting and sign-off are fixed text, so
 * the model cannot change who the letter is addressed to or from. Pure.
 */
import {
  checkComposedAnswer,
  type ComposedSentence,
  type PostingContext,
} from '../answers/compose-check.js';
import type { CitableFact, ProvenanceIssue, VoiceRules } from '../provenance/types.js';

export const COVER_LIMIT = { maxWords: 330, maxChars: 2_400 } as const;

export interface CoverModelOutput {
  readonly paragraphs: readonly { readonly sentences: readonly ComposedSentence[] }[];
  readonly declined: 'insufficient_facts' | null;
}

export interface CoverContext {
  /** Citable facts the model was offered (nothing else may be cited). */
  readonly facts: readonly CitableFact[];
  readonly posting: PostingContext;
  readonly bannedPhrases: readonly string[];
  readonly voice?: VoiceRules | null;
  /** Name for the sign-off, from the user's profile. Null signs off without a name. */
  readonly signoffName: string | null;
}

export interface CoverLetter {
  readonly greeting: string;
  readonly paragraphs: readonly string[];
  readonly closing: string;
}

export type CoverFailure = 'declined' | 'no_experience' | 'too_long';

export type CoverResult =
  | {
      readonly ok: true;
      readonly letter: CoverLetter;
      /** Union of the fact ids the kept experience sentences cite. */
      readonly factIds: readonly string[];
      readonly issues: readonly ProvenanceIssue[];
      readonly dropped: readonly string[];
    }
  | {
      readonly ok: false;
      readonly failure: CoverFailure;
      readonly issues: readonly ProvenanceIssue[];
      readonly dropped: readonly string[];
    };

/** Plain-text form of a letter, as stored in the artifact. */
export function renderCoverLetter(l: CoverLetter): string {
  return [l.greeting, ...l.paragraphs, l.closing].join('\n\n');
}

export function assembleCoverLetter(out: CoverModelOutput, ctx: CoverContext): CoverResult {
  const flat = out.paragraphs.flatMap((p) => p.sentences);
  const checked = checkComposedAnswer(flat, out.declined !== null, {
    facts: ctx.facts,
    posting: ctx.posting,
    bannedPhrases: ctx.bannedPhrases,
    voice: ctx.voice ?? null,
    limit: {
      maxChars: COVER_LIMIT.maxChars,
      targetChars: Math.floor(COVER_LIMIT.maxChars * 0.8),
      maxWords: COVER_LIMIT.maxWords,
    },
  });
  if (!checked.ok) {
    return {
      ok: false,
      failure: checked.failure ?? 'no_experience',
      issues: checked.issues,
      dropped: checked.dropped,
    };
  }
  // checkComposedAnswer keeps the caller's sentence objects, so paragraphs are rebuilt by identity.
  const kept = new Set<ComposedSentence>(checked.sentences);
  const paragraphs = out.paragraphs
    .map((p) =>
      p.sentences
        .filter((s) => kept.has(s))
        .map((s) => s.text.trim())
        .join(' '),
    )
    .filter((t) => t !== '');
  const name = ctx.signoffName?.trim() ?? '';
  return {
    ok: true,
    letter: {
      greeting: 'Dear Hiring Team,',
      paragraphs,
      closing: name === '' ? 'Sincerely,' : `Sincerely,\n${name}`,
    },
    factIds: checked.factIds,
    issues: checked.issues,
    dropped: checked.dropped,
  };
}
