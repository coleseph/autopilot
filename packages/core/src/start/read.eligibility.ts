/**
 * Reader 2 of T-866 D3: sponsorship, US person and clearance. These answers are later sent to
 * employers, so silence is better than a guess: only whole phrases from the table give a fact,
 * and a negating or hedging word in any other clause gives none (the "not" rule is not used).
 */
import type { StartFacts } from '@autopilot/contracts';

type Eligibility = Pick<StartFacts, 'needsSponsorship' | 'usPerson' | 'clearance'>;
type Key = keyof Eligibility;

export interface EligibilityRead {
  readonly facts: { readonly [K in Key]?: NonNullable<Eligibility[K]>['value'] };
  /** Ranges of every clause that spoke of these topics, so that no other reader uses its words. */
  readonly ranges: readonly (readonly [number, number])[];
}

const NEED = String.raw`(?:need|needs|require|requires|requiring|needing)`;
const DONT = String.raw`(?:do not|don't|dont|doesn't|does not|won't|will not|never)`;
const ANY = String.raw`(?:(?:a|any|work|visa|employment|immigration)\s+)*`;
const US = String.raw`(?:us|u\.s\.|u\.s|american|united states)`;

const TOPIC =
  /\b(?:sponsor\w*|visas?|h-?1b|opt|f-?1|green card|permanent resident|citizens?(?:ship)?|clearance|cleared|ts\/sci|top secret|authorized to work)\b/u;
const NEGATING =
  /\b(?:not|no|never|without|don't|dont|doesn't|won't|can't|cant|isn't|cannot|non)\b/u;
const HEDGE = /\b(?:if|might|may|maybe|possibly|unless|whether)\b/u;
// Words that say the clause is about someone else, another time or a plan, not what the person is.
const SILENT =
  /\b(?:appl(?:y|ying|ied|ication)|wait(?:ing)?|soon|pending|lost|used to|before|previously|formerly|once|hoping|hope|planning|travel\w*|requirements?|husband|wife|spouse|partner|married|friends?|parents?|brother|sister|son|daughter|was|were|had|abroad)\b/u;
// Only these words may follow a phrase; anything else ("for my trip", "lawyer", "in the UK") says more.
const AFTER_OK = new Set(
  'now currently today too also as well and so please right already actually yes holder holders status in the us u.s. united states america here for work to a an visa sponsorship needed required necessary is one active that thanks thank you ok okay though just really still'.split(
    ' ',
  ),
);
const QUESTION =
  /^\s*(?:do|does|did|can|could|will|would|should|is|are|am|what|how|why|whether|when|where)\b/u;
// Only these words may come before a phrase, so that the person is the one it speaks of.
const SUBJECTS = new Set(['i', "i'm", 'im', "i've", 'ive', 'we', "we're"]);
const FILLERS = new Set(
  'am have hold got currently also now really just will do a an the my valid active current yes and so ok yeah well still'.split(
    ' ',
  ),
);

const COULD_GET = /\b(?:can|could|able to|willing to|eligible to|will)\s+(?:get|obtain|apply)\b/u;

const TABLE: readonly { key: Key; yes: RegExp[]; no: RegExp[] }[] = [
  {
    key: 'needsSponsorship',
    yes: [
      new RegExp(String.raw`\b${NEED}\s+${ANY}(?:sponsorship|visa)\b`, 'u'),
      /\bon (?:an? )?(?:h-?1b|opt|stem opt|f-?1|tn|l-?1)(?![\w-])/u,
      /\b(?:have|hold) (?:an? )?(?:h-?1b|opt|f-?1)(?![\w-])/u,
    ],
    no: [
      new RegExp(String.raw`\b${DONT}\s+${NEED}\s+${ANY}(?:sponsorship|visa)\b`, 'u'),
      /\bno (?:visa |work )?(?:visa |sponsorship )?(?:sponsorship|visa) (?:is )?(?:needed|required|necessary)\b/u,
      /\bauthorized to work (?:in the (?:us|u\.s\.|united states) )?without (?:a )?(?:visa|sponsorship)\b/u,
    ],
  },
  {
    key: 'usPerson',
    yes: [
      new RegExp(String.raw`\b${US} citizen\b`, 'u'),
      /\bgreen card(?: holder)?\b/u,
      /\bpermanent resident\b/u,
    ],
    no: [new RegExp(String.raw`\bnot an? ${US} citizen or (?:permanent )?resident\b`, 'u')],
  },
  {
    key: 'clearance',
    yes: [
      /\b(?:have|hold|got) (?:an? )?(?:active |current )?(?:(?:secret|top secret|ts) )?clearance\b/u,
      /\bactive (?:security )?clearance\b/u,
      /\bts\/sci\b/u,
      /\b(?:i am|i'm|im) cleared\b/u,
    ],
    no: [
      /\bno (?:security )?clearance\b/u,
      /\b(?:don't|dont|do not) have (?:a |any )?(?:security )?clearance\b/u,
      /\bclearance (?:has )?expired\b/u,
    ],
  },
];

const TOPIC_ALL = new RegExp(TOPIC.source, 'gu');

function firstMatch(res: readonly RegExp[], text: string): RegExpExecArray | null {
  for (const re of res) {
    const m = re.exec(text);
    if (m !== null) return m;
  }
  return null;
}

type Facts = Record<string, boolean | 'none' | 'held'>;

const wordsOf = (s: string): string[] => s.split(/\s+/u).filter((w) => w !== '');

function aboutSpeaker(before: string, after: string): boolean {
  return (
    wordsOf(before).every((w) => FILLERS.has(w) || SUBJECTS.has(w)) &&
    wordsOf(after).every((w) => AFTER_OK.has(w))
  );
}

function applyRow(
  row: (typeof TABLE)[number],
  clause: string,
  facts: Facts,
  ranges: [number, number][],
  offset: number,
): void {
  const no = firstMatch(row.no, clause);
  const yes = no === null && !NEGATING.test(clause) ? firstMatch(row.yes, clause) : null;
  const hit = no ?? yes;
  if (hit === null) return;
  const end = hit.index + hit[0].length;
  if (!aboutSpeaker(clause.slice(0, hit.index), clause.slice(end))) return;
  ranges.push([offset + hit.index, offset + hit.index + hit[0].length]);
  const said = no === null;
  facts[row.key] = row.key === 'clearance' ? (said ? 'held' : 'none') : said;
}

function readClause(
  clause: string,
  facts: Facts,
  ranges: [number, number][],
  offset: number,
): void {
  const topics = [...clause.matchAll(TOPIC_ALL)];
  // Only the words of the topic are used up, so that a title in the same clause is still read.
  for (const t of topics) ranges.push([offset + t.index, offset + t.index + t[0].length]);
  if (topics.length === 0 || HEDGE.test(clause) || SILENT.test(clause)) return;
  for (const row of TABLE) applyRow(row, clause, facts, ranges, offset);
}

export function readEligibility(text: string): EligibilityRead {
  // "but" ends a clause like a comma does; the replacement keeps every offset.
  const lower = text
    .toLowerCase()
    .replace(/[’]/gu, "'")
    .replace(/\bbut\b/gu, ',  ');
  const facts: Facts = {};
  const ranges: [number, number][] = [];
  for (const sentence of lower.matchAll(/[^.!?;]+[.!?;]?/gu)) {
    // A question asks; it says nothing about the person.
    if (sentence[0].endsWith('?') || QUESTION.test(sentence[0])) continue;
    const kept = facts.clearance;
    let skip = false;
    for (const part of sentence[0].matchAll(/[^,]+/gu)) {
      // "No, I am a US citizen" is a reply that turns the next clause round: it gives nothing.
      const bare = /^\s*(?:no|nope|nah)\s*$/u.test(part[0]);
      const was = skip;
      skip = bare;
      if (bare || was) continue;
      readClause(part[0], facts, ranges, sentence.index + part.index);
    }
    // "No clearance, but I can get one" says nothing about holding one.
    if (COULD_GET.test(sentence[0]) && /clearance/u.test(sentence[0])) {
      if (kept === undefined) delete facts.clearance;
      else facts.clearance = kept;
    }
  }
  return { facts, ranges };
}
