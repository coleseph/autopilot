/**
 * draftOutreach golden cases (T-604, docs/design/T-604.md sections 8 and 12 test 13). Five invented
 * people (the tailorResume personas) x four invented postings give 20 cases. The route input is
 * exactly what the outreach plan sends: company, job title and requirements, the recipient's role
 * bucket and title (never a name or address), the ask, two to four verified facts and the banned
 * phrases. The ideal output is built by rule from the facts, so it is what `checkOutreachDraft`
 * (packages/agents) must accept with no problems:
 *
 * - subject: the job title and the company;
 * - body: `Hi {{first_name}},`, one sentence saying why the user is writing, one or two first-person
 *   sentences that restate a cited fact, and one sentence with the ask for the case's bucket.
 */
import {
  buildVoiceContext,
  selectFacts,
  type CitableFact,
  type TailorPosting,
} from '@autopilot/core';
import { firstPerson, PERSONA_KEYS } from './answer-free-text.js';
import { personaData } from './tailor-resume.js';

export type Bucket = 'hiring_manager' | 'recruiter' | 'team_member' | 'role_address';
export type Ask = 'intro_call' | 'referral_question' | 'role_question';

/** The plan's default ask per bucket (packages/agents/src/outreach/plan.ts `DEFAULT_ASK`). */
export const DEFAULT_ASK: Readonly<Record<Bucket, Ask>> = {
  hiring_manager: 'intro_call',
  recruiter: 'role_question',
  team_member: 'referral_question',
  role_address: 'role_question',
};

export const ASK_SENTENCE: Readonly<Record<Ask, string>> = {
  intro_call: 'Would you be open to a 15-minute call to hear more about the team?',
  referral_question: 'Could you point me to someone who can advise on, or refer for, this role?',
  role_question: 'Could you tell me what the team values most in this role?',
};

const RECIPIENTS: readonly { bucket: Bucket; roleTitle: string | null }[] = [
  { bucket: 'hiring_manager', roleTitle: 'Engineering Manager' },
  { bucket: 'recruiter', roleTitle: 'Technical Recruiter' },
  { bucket: 'team_member', roleTitle: 'Staff Engineer' },
  { bucket: 'role_address', roleTitle: null },
];

function recipientFor(n: number): { bucket: Bucket; roleTitle: string | null } {
  const r = RECIPIENTS[n % RECIPIENTS.length];
  if (r === undefined) throw new Error('no recipients');
  return r;
}

export interface OutreachRouteInput {
  company: string;
  job: { title: string; requirements: string[] };
  recipient: { bucket: Bucket; roleTitle: string | null };
  ask: Ask;
  facts: { id: string; text: string }[];
  bannedPhrases: string[];
}

export interface OutreachExpected {
  subject: string;
  body: string;
  factIds: string[];
}

export interface OutreachCase {
  id: string;
  persona: string;
  input: OutreachRouteInput;
  expected: OutreachExpected;
  /** What the validator is given. */
  facts: CitableFact[];
}

const has = (hay: string, term: string): boolean => hay.toLowerCase().includes(term.toLowerCase());

function makeCase(
  persona: string,
  k: number,
  recipient: { bucket: Bucket; roleTitle: string | null },
  roles: Parameters<typeof selectFacts>[1],
  facts: CitableFact[],
  p: TailorPosting,
): OutreachCase {
  if (p.company === null) throw new Error('golden postings name a company');
  const company = p.company;
  const picked = selectFacts(facts, roles, p.terms, { maxRoles: 5, maxFactsPerRole: 4 })
    .flatMap((s) => s.facts)
    .slice(0, 4);
  const lead = picked.find((f) => p.terms.some((t) => has(f.text, t))) ?? picked[0];
  const second = picked.find((f) => f.id !== lead?.id);
  if (lead === undefined || second === undefined) throw new Error('persona needs two facts');
  const ask = DEFAULT_ASK[recipient.bucket];
  const body = [
    'Hi {{first_name}},',
    '',
    `I am writing about the ${p.title} role at ${company}. ${firstPerson(lead.text)} ${firstPerson(second.text)}`,
    '',
    ASK_SENTENCE[ask],
  ].join('\n');
  return {
    id: `golden-outreach-${persona}-${String(k + 1)}`,
    persona,
    input: {
      company,
      job: { title: p.title, requirements: [...p.terms] },
      recipient,
      ask,
      facts: picked.map((f) => ({ id: f.id, text: f.text })),
      bannedPhrases: [...buildVoiceContext(null, []).bannedPhrases],
    },
    expected: { subject: `${p.title} at ${company}`, body, factIds: [lead.id, second.id] },
    facts: picked,
  };
}

export function goldenCases(): OutreachCase[] {
  return PERSONA_KEYS.flatMap((key, pi) => {
    const d = personaData(key);
    return d.postings.map((p, k) => makeCase(key, k, recipientFor(pi + k), d.roles, d.facts, p));
  });
}

export const wordCount = (text: string): number => text.trim().split(/\s+/).filter(Boolean).length;
