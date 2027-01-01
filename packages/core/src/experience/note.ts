/**
 * What we read from one described experience, checked by code (T-741 D5 and D6,
 * docs/design/T-741.md). The model proposes values, each with the quote that carries it. Code
 * decides what is kept: a quote that is not in the person's words drops its value, a sentence that
 * adds a number, a tool or scope is replaced by the person's own words, and a title or an
 * organisation must stand in its quote. Then `nextQuestion` chooses the one question that may be
 * asked, from fixed text; the model never writes a question. Pure.
 */
import { checkFaithfulness, contentWords, toolInQuotes } from './faithfulness.js';
import { locateQuote, looseView, type Span } from './locate.js';
import { checkedDate, looselyIn, PRESENT, type ValidDate } from './validate.js';

export const MAX_NOTE_FACTS = 8;
/** The provenance validator refuses a claim longer than this. */
export const MAX_NOTE_LINE_CHARS = 400;

export interface ProposedNoteDate {
  year: number;
  month: number | null;
  quote: string;
}
export interface ProposedNote {
  title: { text: string; quote: string } | null;
  organisation: { text: string; quote: string } | null;
  start: ProposedNoteDate | null;
  end: ProposedNoteDate | 'present' | null;
  facts: {
    text: string;
    quote: string;
    about: 'did' | 'result';
    metric: { value: number; unit: string } | null;
    tools: string[];
  }[];
}

export interface ValidNoteFact {
  text: string;
  about: 'did' | 'result';
  metric: { value: number; unit: string } | null;
  tools: string[];
  /** The model's sentence added something and was replaced with the person's own words. */
  rewritten: boolean;
}
export interface ValidNote {
  title: string | null;
  organisation: string | null;
  start: ValidDate | null;
  end: ValidDate | 'present' | null;
  facts: ValidNoteFact[];
}

export type NoteAsk = 'did' | 'result';
export const NOTE_QUESTIONS: Readonly<Record<NoteAsk, string>> = {
  did: 'What did you do yourself?',
  result: 'What came of it? A number helps, and so does what changed.',
};

/** Cuts at the last sentence end that fits; without one, at the last word that fits. */
export function cutLine(text: string, max = MAX_NOTE_LINE_CHARS): string {
  const t = text.trim();
  if (t.length <= max) return t;
  const head = t.slice(0, max);
  const end = Math.max(head.lastIndexOf('. '), head.lastIndexOf('! '), head.lastIndexOf('? '));
  if (end > 0) return head.slice(0, end + 1);
  const space = head.lastIndexOf(' ');
  return (space > 0 ? head.slice(0, space) : head).trim();
}

/** The person's own words for a quote, without a bullet marker, cut to a claim that may be printed. */
const ownWords = (words: string, span: Span): string =>
  cutLine(words.slice(span[0], span[1]).replace(/^-\s+/u, ''));

function checkedPhrase(
  v: { text: string; quote: string } | null,
  words: string,
  view: ReturnType<typeof looseView>,
): string | null {
  if (v === null) return null;
  if (locateQuote(words, v.quote, 0, view) === null || !looselyIn(v.text, v.quote)) return null;
  return v.text.trim();
}

function checkedWhen(
  d: ProposedNoteDate | null,
  words: string,
  view: ReturnType<typeof looseView>,
): ValidDate | null {
  if (d === null) return null;
  const span = locateQuote(words, d.quote, 0, view);
  if (span === null) return null;
  return checkedDate({ year: d.year, month: d.month }, words.slice(span[0], span[1]));
}

/** Stricter than a resume line: a short story has no room for a word the person did not write, and
 * one changed word ("won" for "came close to winning") is the whole difference. */
function faithful(f: ProposedNote['facts'][number]): boolean {
  const { numbersOk, wordsOk: nearlyOk } = checkFaithfulness(
    f.text,
    f.quote,
    f.metric?.value ?? null,
  );
  const own = new Set(contentWords(f.quote));
  const wordsOk = nearlyOk && contentWords(f.text).every((w) => own.has(w));
  const placeholder = /\[(?:URL_\d+|EMAIL|PHONE|ADDRESS|NAME|REDACTED)\]/u.test(f.text);
  return numbersOk && wordsOk && !placeholder;
}

function checkedFact(
  f: ProposedNote['facts'][number],
  words: string,
  view: ReturnType<typeof looseView>,
): ValidNoteFact | null {
  const span = locateQuote(words, f.quote, 0, view);
  if (span === null) return null;
  const tools = f.tools.filter((t) => toolInQuotes(t, [f.quote]));
  if (faithful(f) && f.text.trim().length <= MAX_NOTE_LINE_CHARS)
    return { text: f.text.trim(), about: f.about, metric: f.metric, tools, rewritten: false };
  const metric =
    f.metric && checkFaithfulness('', f.quote, f.metric.value).numbersOk ? f.metric : null;
  return { text: ownWords(words, span), about: f.about, metric, tools, rewritten: true };
}

/** Validates a proposal against the screened words it was read from. */
export function validateNote(proposal: ProposedNote, words: string): ValidNote {
  const view = looseView(words);
  const seen = new Set<string>();
  const facts = proposal.facts.flatMap((f) => {
    const valid = checkedFact(f, words, view);
    if (valid === null || seen.has(valid.text)) return [];
    seen.add(valid.text);
    return [valid];
  });
  const end =
    proposal.end === 'present'
      ? PRESENT.test(words)
        ? ('present' as const)
        : null
      : checkedWhen(proposal.end, words, view);
  return {
    title: checkedPhrase(proposal.title, words, view),
    organisation: checkedPhrase(proposal.organisation, words, view),
    start: checkedWhen(proposal.start, words, view),
    end,
    facts: facts.slice(0, MAX_NOTE_FACTS),
  };
}

/** D6: at most one question, never in round 2, chosen by what was read and worded by code. */
export function nextQuestion(valid: ValidNote, round: 1 | 2): NoteAsk | null {
  if (round === 2) return null;
  if (!valid.facts.some((f) => f.about === 'did')) return 'did';
  if (!valid.facts.some((f) => f.about === 'result')) return 'result';
  return null;
}
