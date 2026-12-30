/**
 * The doc 21 section 4 table as data, and `judge` (T-864, docs/design/T-864.md section 2).
 * Pure: no clock, no randomness, no I/O. T-865 binds the constants as query parameters, so the SQL
 * holds no second copy of the lists; its brute-force test calls `judge`.
 */
import {
  START_LEVELS,
  yearlyPay,
  type DependFact,
  type StartFacts,
  type StartLevel,
  type WorkType,
} from '@autopilot/contracts';

export interface StartRole {
  /** null: the posting states none. */
  readonly level: StartLevel | 'intern' | null;
  /** The stated top of the range, yearly. */
  readonly payTopYearly: number | null;
  readonly payCurrency: string | null;
  readonly workType: 'permanent' | 'contract' | 'temporary' | 'internship' | null;
  /** `job_search.sponsorship = 'stated_no'`. */
  readonly refusesSponsorship: boolean;
  readonly needsUsPerson: boolean;
  readonly needsClearance: boolean;
}

export type Verdict =
  | { readonly is: 'fits' }
  | { readonly is: 'out' }
  | { readonly is: 'depends'; readonly on: readonly DependFact[] };

const LADDERS: readonly (readonly StartLevel[])[] = [
  ['junior', 'mid', 'senior', 'staff', 'principal', 'distinguished'],
  ['manager', 'senior_manager', 'director', 'senior_director', 'vp', 'c_level'],
];

/** One row per level: the level and one step either side on its own ladder. No level crosses ladders. */
export const LEVELS_THAT_PASS = Object.fromEntries(
  LADDERS.flatMap((ladder) =>
    ladder.map((level, i) => [level, ladder.slice(Math.max(0, i - 1), i + 2)] as const),
  ),
) as unknown as Readonly<Record<StartLevel, readonly StartLevel[]>>;

/** With the person's level unknown, a role at any level except these depends on it. */
export const LEVELS_THAT_DEPEND: readonly StartLevel[] = START_LEVELS.filter(
  (l) => l !== 'mid' && l !== 'senior',
);

/** With the person's work types unknown, a role of any of these depends on them. */
export const TYPES_THAT_DEPEND = ['contract', 'temporary', 'internship'] as const;

function effectiveType(role: StartRole): StartRole['workType'] {
  return role.workType ?? (role.level === 'intern' ? 'internship' : null);
}

function choiceOf(role: StartRole): WorkType | null {
  const type = effectiveType(role);
  if (type === null) return null;
  return type === 'temporary' ? 'contract' : type;
}

type Test = (role: StartRole, facts: StartFacts) => boolean;

function levelFails(role: StartRole, facts: StartFacts): boolean {
  if (!facts.level || role.level === null || role.level === 'intern') return false;
  return !LEVELS_THAT_PASS[facts.level.value].includes(role.level);
}

function payFails(role: StartRole, facts: StartFacts): boolean {
  if (!facts.lowestPay || role.payTopYearly === null) return false;
  return role.payCurrency === 'USD' && role.payTopYearly < yearlyPay(facts.lowestPay.value);
}

function typeFails(role: StartRole, facts: StartFacts): boolean {
  const choice = choiceOf(role);
  return facts.workType !== undefined && choice !== null && !facts.workType.value.includes(choice);
}

const sponsorFails: Test = (role, facts) =>
  facts.needsSponsorship?.value === true && role.refusesSponsorship;
const usPersonFails: Test = (role, facts) => facts.usPerson?.value === false && role.needsUsPerson;
const clearanceFails: Test = (role, facts) =>
  facts.clearance?.value === 'none' && role.needsClearance;

const FAILS: readonly Test[] = [
  levelFails,
  payFails,
  typeFails,
  sponsorFails,
  usPersonFails,
  clearanceFails,
];

function levelDepends(role: StartRole): boolean {
  return role.level !== null && role.level !== 'intern' && LEVELS_THAT_DEPEND.includes(role.level);
}

function typeDepends(role: StartRole): boolean {
  const t = effectiveType(role);
  return t !== null && (TYPES_THAT_DEPEND as readonly string[]).includes(t);
}

/** Per depend fact, in table order: the role depends on it when the fact is unknown and this holds. */
const DEPENDS: readonly (readonly [DependFact, (role: StartRole) => boolean])[] = [
  ['level', levelDepends],
  ['workType', typeDepends],
  ['needsSponsorship', (r) => r.refusesSponsorship],
  ['usPerson', (r) => r.needsUsPerson],
  ['clearance', (r) => r.needsClearance],
];

/** Any known fact the role fails makes it `out`; otherwise the unknown facts it depends on. */
export function judge(role: StartRole, facts: StartFacts): Verdict {
  if (FAILS.some((fails) => fails(role, facts))) return { is: 'out' };
  const on = DEPENDS.filter(([fact, depends]) => facts[fact] === undefined && depends(role)).map(
    ([fact]) => fact,
  );
  return on.length === 0 ? { is: 'fits' } : { is: 'depends', on };
}
