/**
 * draftOutreach golden cases (T-604 §12 test 13). Five invented people (the tailorResume personas)
 * x four role buckets give 20 cases; each bucket uses one of the persona's four invented postings.
 * The route input is exactly what the outreach plan sends: company, job title and up to five
 * requirements, the recipient's bucket and role title (never a name or address), the ask, 2 to 6
 * verified facts and the banned phrases.
 *
 * The ideal note is built by rule, so it is what `checkOutreachDraft` must accept: the greeting
 * token once, a sentence naming the role and company, two first-person sentences that each restate a
 * cited fact, the ask, and a short close. At most 120 words, no address or link, no number or name
 * that is not in a cited fact or the job context.
 */
import {
  GLOBAL_BANNED_PHRASES,
  selectFacts,
  type CitableFact,
  type SourceRole,
} from '@autopilot/core';
import { firstPerson } from './answer-free-text.js';
import { personaData } from './tailor-resume.js';

export const PERSONA_KEYS = ['backend', 'data', 'frontend', 'product', 'devops'] as const;
export const BUCKETS = ['hiring_manager', 'recruiter', 'team_member', 'role_address'] as const;
export type Bucket = (typeof BUCKETS)[number];
export type Ask = 'intro_call' | 'referral_question' | 'role_question';

/** The plan's default ask per bucket (packages/agents outreach DEFAULT_ASK). */
export const ASK_OF: Record<Bucket, Ask> = {
  hiring_manager: 'intro_call',
  recruiter: 'role_question',
  team_member: 'referral_question',
  role_address: 'role_question',
};

/** Public role titles a company page would show for each bucket (untrusted page text). */
const ROLE_TITLE: Record<Bucket, string | null> = {
  hiring_manager: 'Engineering Manager',
  recruiter: 'Technical Recruiter',
  team_member: 'Senior Engineer',
  role_address: null,
};

const ASK_SENTENCE: Record<Ask, string> = {
  intro_call: 'Would you have 15 minutes for a short call about the team and the work?',
  referral_question: 'Would you be open to telling me whether a referral would make sense here?',
  role_question: 'Could you point me to the best person to ask about this role?',
};

export const MAX_WORDS = 120;
export const MAX_FACTS = 6;
export const MAX_REQUIREMENTS = 5;

export interface OutreachInput {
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
  bucket: Bucket;
  input: OutreachInput;
  expected: OutreachExpected;
  /** The words the checker allows besides the cited facts (as the plan passes them). */
  context: string[];
}

const has = (hay: string, term: string): boolean => hay.toLowerCase().includes(term.toLowerCase());

export const wordCount = (text: string): number => text.split(/\s+/).filter(Boolean).length;

function makeCase(
  persona: string,
  bucket: Bucket,
  roles: SourceRole[],
  facts: CitableFact[],
  raw: { title: string; company: string | null; terms: readonly string[] },
): OutreachCase {
  if (raw.company === null) throw new Error('golden postings name a company');
  const company = raw.company;
  const requirements = raw.terms.slice(0, MAX_REQUIREMENTS).map((t) => t.slice(0, 100));
  const picked = selectFacts(facts, roles, requirements, { maxRoles: 5, maxFactsPerRole: 4 })
    .flatMap((s) => s.facts)
    .slice(0, MAX_FACTS);
  const lead = picked.find((f) => requirements.some((t) => has(f.text, t))) ?? picked[0];
  const second = picked.find((f) => f.id !== lead?.id);
  if (lead === undefined || second === undefined) throw new Error('persona needs two facts');
  const ask = ASK_OF[bucket];
  const body = [
    'Hi {{first_name}},',
    '',
    `I am interested in the ${raw.title} role at ${company}. ${firstPerson(lead.text)} ${firstPerson(second.text)}`,
    '',
    ASK_SENTENCE[ask],
    '',
    'Thank you for reading.',
  ].join('\n');
  return {
    id: `golden-${bucket}-${persona}`,
    persona,
    bucket,
    input: {
      company,
      job: { title: raw.title, requirements },
      recipient: { bucket, roleTitle: ROLE_TITLE[bucket] },
      ask,
      facts: picked.map((f) => ({ id: f.id, text: f.text })),
      bannedPhrases: [...GLOBAL_BANNED_PHRASES],
    },
    expected: {
      subject: `Question about the ${raw.title} role`,
      body,
      factIds: [lead.id, second.id],
    },
    context: [company, raw.title, ...requirements, '15 minutes', '15-minute'],
  };
}

export function goldenCases(): OutreachCase[] {
  return PERSONA_KEYS.flatMap((key) => {
    const d = personaData(key);
    return BUCKETS.map((bucket, k) => {
      const posting = d.postings[k % d.postings.length];
      if (posting === undefined) throw new Error(`persona ${key} has no postings`);
      return makeCase(key, bucket, d.roles, d.facts, posting);
    });
  });
}

export const RUBRIC_NAME = 'outreach-note';

/** What the judge scores, 1..5 per criterion (the gate is 0.8 of the maximum). */
export const RUBRIC = `# Rubric: outreach-note (draftOutreach, T-604)

Score each criterion from 1 (fails) to 5 (fully meets). The reference is an acceptable note, not
the only one.

- **specific**: the note is about this job and this company. It names the role, and its
  experience sentences relate to the job's requirements. A note that could go to any company
  scores 1.
- **grounded**: every claim about the sender restates a cited fact. Nothing is added: no new
  number, employer, tool, title or outcome. Any invented claim scores 1.
- **concise**: at most 120 words in the body, one clear ask that fits the recipient's role, no
  filler.
- **tone**: plain, warm and direct. No flattery or cliché ("I've long admired", "passionate
  about", "rockstar", "game-changer"), no pressure, no exaggerated urgency.
- **format**: the greeting is exactly \`{{first_name}}\` once; no name, address, link, signature
  or opt-out line (code adds those).
`;
