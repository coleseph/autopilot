/**
 * Validation of a cover letter the user edited (T-708 design section 5.1). Pure. The server runs
 * this on every edit, so a line the user adds is held to the rules the generator was held to
 * (assembleCoverLetter): a sentence is either an experience sentence, checked as a claim against
 * the facts the letter cites, or a context sentence about the company or role, checked against the
 * posting and allowed no claim about the user. A letter needs at least one experience sentence.
 * The greeting and the sign-off are not checked; they carry no claim.
 *
 * Issues carry codes, paths and character offsets into the submitted text, never the text itself.
 */
import { checkContextSentence, type PostingContext } from '../answers/compose-check.js';
import { withinLimit } from '../answers/length.js';
import { checkClaim, checkVoice } from '../provenance/claims.js';
import { issueSpan, type IssueSpan } from '../provenance/span.js';
import type { CitableFact, ProvenanceIssue, ProvenanceContext } from '../provenance/types.js';
import { COVER_LIMIT } from './assemble.js';

export interface CoverEditLetter {
  readonly text: string;
  readonly factIds: readonly string[];
}

export interface CoverEditContext {
  /** Every fact the user may cite, with the voice and banned-phrase rules. */
  readonly provenance: ProvenanceContext;
  /** The posting the letter is for; null when the company is unknown (no context sentences then). */
  readonly posting: PostingContext | null;
}

export type CoverEditIssue = ProvenanceIssue & { readonly span: IssueSpan };

export interface CoverEditResult {
  readonly ok: boolean;
  readonly issues: readonly CoverEditIssue[];
}

interface Piece {
  readonly text: string;
  readonly start: number;
}

const GREETING = /^dear\b/iu;
const SIGN_OFF =
  /^(sincerely|best regards|kind regards|warm regards|regards|best|yours|respectfully|thank you|thanks)\b/iu;

/** Sentences of the body with their offsets in `text`, split on . ! ? followed by space or the end. */
export function splitSentences(text: string, from = 0, to = text.length): Piece[] {
  const out: Piece[] = [];
  let start = from;
  const flush = (end: number): void => {
    let s = start;
    let e = end;
    while (s < e && /\s/u.test(text.charAt(s))) s += 1;
    while (e > s && /\s/u.test(text.charAt(e - 1))) e -= 1;
    if (e > s) out.push({ text: text.slice(s, e), start: s });
    start = end;
  };
  for (let i = from; i < to; i += 1) {
    const c = text.charAt(i);
    if (c !== '.' && c !== '!' && c !== '?') continue;
    // Swallow a run of terminators and closing quotes, then require a break.
    let j = i + 1;
    while (j < to && /[.!?"')\]]/u.test(text.charAt(j))) j += 1;
    if (j >= to || /\s/u.test(text.charAt(j))) {
      flush(j);
      i = j - 1;
    }
  }
  flush(to);
  return out;
}

/** Paragraph ranges (blank-line separated) of `text`. */
function paragraphs(text: string): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  const re = /\n[ \t]*\n/gu;
  let start = 0;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    out.push({ start, end: m.index });
    start = m.index + m[0].length;
  }
  out.push({ start, end: text.length });
  return out.filter((p) => text.slice(p.start, p.end).trim() !== '');
}

const blocks = (issues: readonly ProvenanceIssue[]): boolean =>
  issues.some((i) => i.severity === 'block');

/** Greeting and sign-off are not claims: leave the first and last paragraph out when they are those. */
function bodyParagraphs(text: string): ReturnType<typeof paragraphs> {
  let ps = paragraphs(text);
  const first = ps[0];
  if (first !== undefined && GREETING.test(text.slice(first.start, first.end).trim()))
    ps = ps.slice(1);
  const last = ps[ps.length - 1];
  if (last !== undefined && SIGN_OFF.test(text.slice(last.start, last.end).trim()))
    ps = ps.slice(0, -1);
  return ps;
}

/** One sentence: 'experience' when it holds up as a claim, otherwise the issues that mark it. */
function checkSentence(
  s: ReturnType<typeof splitSentences>[number],
  path: string,
  cited: readonly string[],
  facts: ReadonlyMap<string, CitableFact>,
  ctx: CoverEditContext,
  allowed: readonly string[],
): 'experience' | CoverEditIssue[] {
  const asClaim = checkClaim({ text: s.text, factIds: cited }, facts, {
    path,
    postingTerms: ctx.provenance.postingTerms,
    bannedPhrases: ctx.provenance.bannedPhrases,
    voice: ctx.provenance.voice ?? null,
    allowedEntities: allowed,
  });
  if (!blocks(asClaim)) return 'experience';
  // Not supported as a claim about the user: it may still be a plain sentence about the
  // company or the role, which may cite nothing and may say nothing about the user's work.
  const asContext = checkContextSentence(s.text, ctx.posting, {
    path,
    bannedPhrases: ctx.provenance.bannedPhrases,
  });
  const voice: ProvenanceIssue[] = [];
  checkVoice(s.text, ctx.provenance.voice, (code, severity, detail) => {
    voice.push(detail === undefined ? { code, severity, path } : { code, severity, path, detail });
  });
  const found = blocks(asContext) || blocks(voice) ? [...asClaim] : [];
  return found.map((i) => {
    const span = issueSpan(s.text, i);
    return { ...i, span: { start: s.start + span.start, end: s.start + span.end } };
  });
}

export function validateCoverEdit(letter: CoverEditLetter, ctx: CoverEditContext): CoverEditResult {
  const issues: CoverEditIssue[] = [];
  const whole: IssueSpan = { start: 0, end: letter.text.length };
  const facts = new Map<string, CitableFact>(ctx.provenance.facts.map((f) => [f.id, f]));

  for (const id of letter.factIds) {
    if (!facts.has(id))
      issues.push({
        code: 'unknown_fact',
        severity: 'block',
        path: 'coverLetter.factIds',
        span: whole,
      });
  }

  const ps = bodyParagraphs(letter.text);

  const body = ps.map((p) => letter.text.slice(p.start, p.end).trim()).join(' ');
  if (
    !withinLimit(body, {
      maxChars: COVER_LIMIT.maxChars,
      targetChars: COVER_LIMIT.maxChars,
      maxWords: COVER_LIMIT.maxWords,
    })
  ) {
    issues.push({ code: 'too_long', severity: 'block', path: 'coverLetter', span: whole });
  }

  const cited = letter.factIds.filter((id) => facts.has(id));
  const allowed = ctx.posting === null ? [] : [ctx.posting.company, ctx.posting.title];
  let experience = 0;
  let n = 0;
  for (const p of ps) {
    for (const s of splitSentences(letter.text, p.start, p.end)) {
      const path = `coverLetter.sentences[${String(n)}]`;
      n += 1;
      const checked = checkSentence(s, path, cited, facts, ctx, allowed);
      if (checked === 'experience') {
        experience += 1;
        continue;
      }
      issues.push(...checked);
    }
  }
  if (experience === 0 && !issues.some((i) => i.severity === 'block')) {
    issues.push({ code: 'uncited', severity: 'block', path: 'coverLetter', span: whole });
  }
  return { ok: !blocks(issues), issues };
}
