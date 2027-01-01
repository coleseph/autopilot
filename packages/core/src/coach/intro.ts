/**
 * "Tell me about yourself" and its relatives (T-846, F-73). Pure checks for an answer built from the
 * person's own facts and words. Every piece is either supported by facts it cites (the T-401
 * claim checks) or is the person's own words, marked as such and matched against what they typed.
 * A reason for a gap, a dismissal or a change of career is never written by the system: it comes
 * only from the person's own words. Length is judged in spoken seconds at a normal pace.
 */
import { checkClaim } from '../provenance/claims.js';
import { screenStartText } from '../start/screen.js';
import type { CitableFact, ProvenanceIssue, VoiceRules } from '../provenance/types.js';

export const INTRO_KINDS = [
  'intro_30',
  'intro_90',
  'fair_table',
  'why_company',
  'why_leaving',
  'gap',
  'career_change',
] as const;
export type IntroKind = (typeof INTRO_KINDS)[number];

/** Target spoken length in seconds. */
export const INTRO_TARGET_SECONDS: Readonly<Record<IntroKind, number>> = {
  intro_30: 30,
  intro_90: 90,
  fair_table: 20,
  why_company: 45,
  why_leaving: 30,
  gap: 30,
  career_change: 45,
};

/** A normal speaking pace for an answer given to a person. */
export const SPEAKING_WPM = 150;
/** The answer may differ from its target by this much (15%). */
export const LENGTH_TOLERANCE = 0.15;

export interface IntroPiece {
  readonly text: string;
  readonly factIds: readonly string[];
  /** The person's own words, copied from what they typed. */
  readonly own?: boolean;
}

export interface IntroDraft {
  readonly kind: IntroKind;
  readonly pieces: readonly IntroPiece[];
}

export interface IntroContext {
  readonly facts: readonly CitableFact[];
  /** What the person told us for this answer (a reason, a gap, why this company), in their words. */
  readonly ownWords: readonly string[];
  readonly postingTerms: readonly string[];
  readonly bannedPhrases: readonly string[];
  readonly voice?: VoiceRules | null;
  /** The company and role names the answer may say. */
  readonly allowedEntities?: readonly string[];
}

export interface CheckedIntro {
  readonly kind: IntroKind;
  readonly pieces: readonly IntroPiece[];
  readonly text: string;
  readonly seconds: number;
  readonly lengthOk: boolean;
  /** Codes and paths only. */
  readonly issues: readonly ProvenanceIssue[];
}

function wordCount(text: string): number {
  return text.trim() === '' ? 0 : text.trim().split(/\s+/u).length;
}

export function spokenSeconds(text: string): number {
  return Math.round((wordCount(text) / SPEAKING_WPM) * 60);
}

export function withinTarget(seconds: number, kind: IntroKind): boolean {
  const t = INTRO_TARGET_SECONDS[kind];
  return Math.abs(seconds - t) <= t * LENGTH_TOLERANCE;
}

/** Words that give a reason for leaving, a gap or a change. Only the person's own words may carry them. */
const REASON_CUES =
  /\b(because|due to|since|as a result of|laid off|layoff|let go|fired|terminated|dismissed|redundan\w*|resign\w*|quit|burn ?out|burned out|health|ill(ness)?|surgery|pregnan\w*|maternity|paternity|family|caring|caregiv\w*|relocat\w*|moved|visa|immigration|personal reasons|toxic|conflict with|bad manager)\b/iu;

const REASON_KINDS: readonly IntroKind[] = ['why_leaving', 'gap', 'career_change'];

const norm = (s: string): string => s.toLowerCase().replace(/\s+/gu, ' ').trim();

const blocks = (issues: readonly ProvenanceIssue[]): boolean =>
  issues.some((i) => i.severity === 'block');

/**
 * What an own piece may be: a whole box the person typed, or one whole sentence of a box. A piece
 * cut out of the middle of a sentence is refused, because a fragment can say the opposite of the
 * sentence it came from ("I was not fired, I left" -> "fired").
 */
function ownUnitsOf(words: readonly string[]): ReadonlySet<string> {
  const units = new Set<string>();
  for (const w of words) {
    const whole = norm(w);
    if (whole === '') continue;
    units.add(whole);
    for (const sentence of w.split(/(?<=[.!?;])\s+|\n+/u)) {
      const u = norm(sentence);
      if (u !== '') units.add(u);
    }
  }
  return units;
}

export function checkIntro(draft: IntroDraft, ctx: IntroContext): CheckedIntro {
  const facts = new Map(ctx.facts.map((f) => [f.id, f]));
  const ownUnits = ownUnitsOf(ctx.ownWords);
  const issues: ProvenanceIssue[] = [];
  const kept: IntroPiece[] = [];
  const reasonKind = REASON_KINDS.includes(draft.kind);
  draft.pieces.forEach((p, i) => {
    const path = `pieces[${String(i)}]`;
    if (p.own === true) {
      // The person's own words: allowed only when they are what the person typed.
      if (norm(p.text) !== '' && ownUnits.has(norm(p.text)))
        kept.push({ text: p.text.trim(), factIds: [], own: true });
      else issues.push({ code: 'unsupported_claim', severity: 'block', path, detail: 'own' });
      return;
    }
    if (reasonKind && REASON_CUES.test(p.text)) {
      issues.push({ code: 'unsupported_claim', severity: 'block', path, detail: 'reason' });
      return;
    }
    const found = checkClaim({ text: p.text, factIds: [...p.factIds] }, facts, {
      path,
      postingTerms: ctx.postingTerms,
      bannedPhrases: ctx.bannedPhrases,
      voice: ctx.voice ?? null,
      ...(ctx.allowedEntities === undefined ? {} : { allowedEntities: ctx.allowedEntities }),
    });
    issues.push(...found);
    if (!blocks(found)) kept.push({ text: p.text.trim(), factIds: [...new Set(p.factIds)] });
  });
  const text = kept.map((p) => p.text).join(' ');
  const seconds = spokenSeconds(text);
  if (kept.length === 0) issues.push({ code: 'empty', severity: 'block', path: 'pieces' });
  return {
    kind: draft.kind,
    pieces: kept,
    text,
    seconds,
    lengthOk: kept.length > 0 && withinTarget(seconds, draft.kind),
    issues,
  };
}

/**
 * Whether text the person typed into an edit box is clean after the same S3 screen (security ruling
 * 2026-12-31: one gate wherever free text is saved). The screen reads at most 2,000 characters, so a
 * longer edit is screened sentence by sentence; a sentence over the limit, or any one the screen
 * would cut, refuses the whole edit. The answer never says which part or why.
 */
export function editTextIsClean(text: string): boolean {
  const sentences = text.split(/(?<=[.!?;])\s+|\n+/u).filter((x) => x.trim() !== '');
  if (sentences.length === 0) return false;
  for (const x of sentences) if (screenOwnWords([x]) === null) return false;
  // One call over the whole text catches a phrase that spans two sentences, while it fits.
  const whole = text.replace(/\s+/gu, ' ').trim();
  return whole.length > 2_000 || screenOwnWords([whole]) !== null;
}

/** How many of the person's own boxes a request may carry. */
export const INTRO_OWN_WORDS_MAX = 4;

/**
 * The person's words that may go on to a model: every box is clean after the S3 screen and reads
 * the same as typed, or the whole set is refused (null). The answer never says which box or why
 * (security ruling 2026-12-31). Empty boxes are dropped.
 */
export function screenOwnWords(words: readonly string[]): readonly string[] | null {
  const out: string[] = [];
  for (const w of words) {
    if (w.trim() === '') continue;
    const s = screenStartText(w);
    if (s.result !== 'clean' || s.text !== w.replace(/\s+/gu, ' ').trim()) return null;
    out.push(s.text);
  }
  return out.slice(0, INTRO_OWN_WORDS_MAX);
}
