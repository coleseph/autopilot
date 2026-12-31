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
const COULD_GET = /\b(?:can|could|able to|willing to|eligible to|will)\s+(?:get|obtain|apply)\b/u;

const TABLE: readonly { key: Key; yes: RegExp[]; no: RegExp[] }[] = [
  {
    key: 'needsSponsorship',
    yes: [
      new RegExp(String.raw`\b${NEED}\s+${ANY}(?:sponsorship|visa)\b`, 'u'),
      /\bon (?:an? )?(?:h-?1b|opt|stem opt|f-?1|tn|l-?1)\b/u,
      /\b(?:have|hold) (?:an? )?(?:h-?1b|opt|f-?1)\b/u,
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
      /\b(?:have|hold|got|with) (?:an? )?(?:active |current )?(?:(?:secret|top secret|ts) )?clearance\b/u,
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
  if (topics.length === 0 || HEDGE.test(clause)) return;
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
  for (const sentence of lower.matchAll(/[^.!?;]+/gu)) {
    const kept = facts.clearance;
    for (const part of sentence[0].matchAll(/[^,]+/gu)) {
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
