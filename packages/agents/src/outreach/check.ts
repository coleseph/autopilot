/**
 * Checks on a generated outreach note before a draft exists (T-604 section 8.2). Pure and
 * deterministic. The model writes only the body; this refuses it unless every cited fact is one we
 * supplied, every number and proper noun in it appears in a cited fact or in the job context, it
 * has exactly one greeting token and nothing else templated, and it carries no address or link.
 */
import { employmentWords } from '@autopilot/core';

export interface OutreachFact {
  readonly id: string;
  readonly text: string;
  /** Given only when the fact is not from a job (T-844). */
  readonly kind?: 'project' | 'education' | 'volunteer';
}

export interface GeneratedOutreach {
  readonly subject: string;
  readonly body: string;
  readonly factIds: readonly string[];
}

export type OutreachProblem =
  | 'no_facts_cited'
  | 'unknown_fact'
  | 'unsupported_number'
  | 'unsupported_term'
  | 'unsupported_job'
  | 'greeting_token'
  | 'stray_token'
  | 'address_or_link'
  | 'banned_phrase'
  | 'too_long'
  | 'empty';

export const GREETING_TOKEN = '{{first_name}}';
export const MAX_SUBJECT_CHARS = 120;
export const MAX_BODY_CHARS = 1_200;

function trimChars(text: string, chars: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && chars.includes(text.charAt(start))) start += 1;
  while (end > start && chars.includes(text.charAt(end - 1))) end -= 1;
  return text.slice(start, end);
}

const EDGE = `("'[]),.;:!?`;

function numbersIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\d[\d,.]*/g)) {
    const n = trimChars(m[0], ',.').replaceAll(',', '');
    if (n !== '') out.push(n);
  }
  return out;
}

/** Tokens that look like a named thing: Capitalised mid-sentence, ALLCAPS, or camel/PascalCase. */
function namedTerms(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split('\n')) {
    let sentenceStart = true;
    for (const raw of line.split(/\s+/)) {
      if (raw === '') continue;
      const t = trimChars(raw, EDGE);
      const first = t.charAt(0);
      const isUpper =
        first !== '' && first === first.toUpperCase() && first !== first.toLowerCase();
      const camel = t.slice(1) !== t.slice(1).toLowerCase();
      const pronoun = t.startsWith("I'") || t.startsWith('I’');
      if (t.length > 1 && !pronoun && !t.includes('{') && (camel || (isUpper && !sentenceStart))) {
        out.push(t);
      }
      sentenceStart = /[.!?]$/.test(raw);
    }
  }
  return out;
}

export function checkOutreachDraft(
  draft: GeneratedOutreach,
  supplied: readonly OutreachFact[],
  context: readonly string[],
  bannedPhrases: readonly string[],
): OutreachProblem[] {
  const problems: OutreachProblem[] = [];
  if (draft.subject.trim() === '' || draft.body.trim() === '') problems.push('empty');
  if (draft.subject.length > MAX_SUBJECT_CHARS || draft.body.length > MAX_BODY_CHARS) {
    problems.push('too_long');
  }
  const byId = new Map(supplied.map((f) => [f.id, f]));
  if (draft.factIds.length === 0) problems.push('no_facts_cited');
  const cited: OutreachFact[] = [];
  for (const id of new Set(draft.factIds)) {
    const fact = byId.get(id);
    if (fact === undefined) problems.push('unknown_fact');
    else cited.push(fact);
  }
  const text = `${draft.subject}\n${draft.body}`;
  const evidence = `${cited.map((f) => f.text).join('\n')}\n${context.join('\n')}`;
  const numbers = new Set(numbersIn(evidence));
  if (numbersIn(text).some((n) => !numbers.has(n))) problems.push('unsupported_number');
  const evidenceLower = evidence.toLowerCase();
  if (namedTerms(text).some((t) => !evidenceLower.includes(t.toLowerCase()))) {
    problems.push('unsupported_term');
  }
  // Nothing cited is a job, so the note may not speak of one. Naming the job they ask about is
  // allowed; its words support no claim.
  const facts = cited.map((f) => f.text).join('\n');
  if (
    cited.length > 0 &&
    cited.every((f) => f.kind !== undefined) &&
    (employmentWords(draft.subject, facts, context, true).length > 0 ||
      employmentWords(draft.body, facts, context).length > 0)
  ) {
    problems.push('unsupported_job');
  }
  const tokenCount = draft.body.split(GREETING_TOKEN).length - 1;
  if (tokenCount !== 1 || draft.subject.includes(GREETING_TOKEN)) problems.push('greeting_token');
  const withoutGreeting = `${draft.subject}\n${draft.body.replaceAll(GREETING_TOKEN, '')}`;
  if (withoutGreeting.includes('{{') || withoutGreeting.includes('}}'))
    problems.push('stray_token');
  for (const token of text.split(/\s+/)) {
    const t = trimChars(token, EDGE).toLowerCase();
    if (
      t.includes('@') ||
      t.startsWith('http://') ||
      t.startsWith('https://') ||
      t.startsWith('www.')
    ) {
      problems.push('address_or_link');
      break;
    }
  }
  const lower = text.toLowerCase();
  if (bannedPhrases.some((p) => p.trim() !== '' && lower.includes(p.trim().toLowerCase()))) {
    problems.push('banned_phrase');
  }
  return [...new Set(problems)];
}
