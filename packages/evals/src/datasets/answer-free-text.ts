/**
 * answerFreeText golden cases (T-404 carry-over). Five invented people (the tailorResume personas)
 * x four invented postings x two composable intents (`why_this_role`, `describe_project`) give 40
 * cases. The route input is exactly what the worker sends. The ideal output is built by rule from
 * the selected facts, so it is what `checkComposedAnswer` must accept with nothing dropped:
 *
 * - `describe_project`: the two best-ranked facts, each as one first-person `experience` sentence.
 * - `why_this_role`: an `experience` sentence for the fact that best matches the posting, a second
 *   one for the next fact, and one `context` sentence that names the job title and the company.
 */
import {
  buildVoiceContext,
  checkContextSentence,
  GLOBAL_BANNED_PHRASES,
  selectFacts,
  type CitableFact,
  type ComposedSentence,
  type LengthLimit,
  type PostingContext,
  type SourceRole,
} from '@autopilot/core';
import { personaData } from './tailor-resume.js';

export type ComposableIntent = 'why_this_role' | 'describe_project';
export const PERSONA_KEYS = ['backend', 'data', 'frontend', 'product', 'devops'] as const;
export const INTENTS: readonly ComposableIntent[] = ['why_this_role', 'describe_project'];

export const QUESTIONS: Record<ComposableIntent, string> = {
  why_this_role: 'Why do you want to work here? (max 600 characters)',
  describe_project: 'Describe a project you are proud of. (max 800 characters)',
};
export const LIMITS: Record<ComposableIntent, LengthLimit> = {
  why_this_role: { maxChars: 600, targetChars: 480 },
  describe_project: { maxChars: 800, targetChars: 640 },
};

export interface RouteInput {
  question: string;
  intent: ComposableIntent;
  facts: { id: string; text: string }[];
  posting: { company: string; title: string; summary: string; terms: string[] };
  voice: { styleHints: string[]; bannedPhrases: string[] };
  limit: LengthLimit;
  retry: null;
}

export interface FreeTextCase {
  id: string;
  persona: string;
  intent: ComposableIntent;
  input: RouteInput;
  expected: { sentences: ComposedSentence[]; declined: null };
  /** What the validator is given. */
  facts: CitableFact[];
  posting: PostingContext;
}

/** "Reduced p95 ..." -> "I reduced p95 ..."; the first word is lower-cased unless it is an acronym. */
export function firstPerson(text: string): string {
  const t = text.trim().replace(/\.$/, '');
  const first = t.split(' ')[0] ?? '';
  const head = /^[A-Z][a-z]/.test(first) ? first.charAt(0).toLowerCase() + first.slice(1) : first;
  return `I ${head}${t.slice(first.length)}.`;
}

const has = (hay: string, term: string): boolean => hay.toLowerCase().includes(term.toLowerCase());

function makeCase(
  persona: string,
  k: number,
  intent: ComposableIntent,
  roles: SourceRole[],
  facts: CitableFact[],
  raw: { title: string; company: string | null; terms: readonly string[] },
): FreeTextCase {
  if (raw.company === null) throw new Error('golden postings name a company');
  const p = { ...raw, company: raw.company };
  const voice = buildVoiceContext(null, []);
  const posting: PostingContext = {
    company: p.company,
    title: p.title,
    summary: `${p.company} is hiring a ${p.title}. The role centres on ${p.terms.join(', ')}.`,
    terms: p.terms,
  };
  const picked = selectFacts(facts, roles, p.terms, { maxRoles: 5, maxFactsPerRole: 4 })
    .flatMap((s) => s.facts)
    .slice(0, 12);
  const lead = picked.find((f) => p.terms.some((t) => has(f.text, t))) ?? picked[0];
  const rest = picked.filter((f) => f.id !== lead?.id);
  if (lead === undefined) throw new Error('persona has no facts');
  const second = rest[0];
  // The validator reads scope words in a title (Manager, Owner) as a claim about the user, so a
  // context sentence is part of the ideal output only when it passes on its own.
  const contextText = `This is the ${p.title} role at ${p.company}.`;
  const contextOk =
    intent === 'why_this_role' &&
    checkContextSentence(contextText, posting, { path: 'p', bannedPhrases: GLOBAL_BANNED_PHRASES })
      .length === 0;
  const sentences: ComposedSentence[] = [
    { text: firstPerson(lead.text), kind: 'experience', factIds: [lead.id] },
    ...(second === undefined
      ? []
      : [{ text: firstPerson(second.text), kind: 'experience' as const, factIds: [second.id] }]),
    ...(contextOk
      ? [{ text: contextText, kind: 'context' as const, factIds: [] as string[] }]
      : []),
  ];
  return {
    id: `golden-${intent}-${persona}-${String(k + 1)}`,
    persona,
    intent,
    input: caseInput(intent, picked, posting, voice),
    expected: { sentences, declined: null },
    facts: picked,
    posting,
  };
}

function caseInput(
  intent: ComposableIntent,
  picked: CitableFact[],
  posting: PostingContext,
  voice: ReturnType<typeof buildVoiceContext>,
): FreeTextCase['input'] {
  return {
    question: QUESTIONS[intent],
    intent,
    facts: picked.map((f) => ({ id: f.id, text: f.text })),
    posting: {
      company: posting.company,
      title: posting.title,
      summary: posting.summary,
      terms: [...posting.terms],
    },
    voice: {
      styleHints: [...voice.styleHints],
      bannedPhrases: [...voice.bannedPhrases],
    },
    limit: LIMITS[intent],
    retry: null,
  };
}

export function goldenCases(): FreeTextCase[] {
  return PERSONA_KEYS.flatMap((key) => {
    const d = personaData(key);
    return INTENTS.flatMap((intent) =>
      d.postings.map((p, k) => makeCase(key, k, intent, d.roles, d.facts, p)),
    );
  });
}

export const BANNED = GLOBAL_BANNED_PHRASES;
