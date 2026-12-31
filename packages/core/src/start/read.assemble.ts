/** Puts what the readers found into changes of the facts (T-866 D3, "what changes and what is added"). */
import {
  WORK_TYPES,
  type StartFacts,
  type StartLevel,
  type StartPay,
  type StartState,
  type WorkType,
} from '@autopilot/contracts';
import { ADDING_WORDS, type Mode } from './lexicon.data.js';
import type { EligibilityRead } from './read.eligibility.js';
import type { Token } from './read.tokens.js';
import type { TitleHit, WorkTypeRead } from './read.titles.js';
import type { ModeRead, WhereRead } from './read.where.js';

/** One fact after the message: a value, or `null` to take it away. `from` names token positions. */
export type ReadChange = {
  [K in keyof StartFacts]-?: {
    readonly key: K;
    readonly value: NonNullable<StartFacts[K]>['value'] | null;
    readonly from: readonly number[];
  };
}[keyof StartFacts];

export interface Parts {
  readonly tokens: readonly Token[];
  readonly pay: StartPay | null;
  readonly payFrom: readonly number[];
  readonly elig: EligibilityRead;
  readonly eligFrom: readonly number[];
  readonly workTypes: WorkTypeRead;
  readonly modes: ModeRead;
  readonly titles: readonly TitleHit[];
  readonly where: WhereRead;
  readonly level: { readonly level: StartLevel | null; readonly from: readonly number[] };
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const uniq = <T>(xs: readonly T[]): T[] => [...new Set(xs)];
const ALL_MODES: readonly Mode[] = ['remote', 'hybrid', 'onsite'];

function titleChange(p: Parts, state: StartState, merge: boolean): ReadChange | null {
  const said = uniq(p.titles.filter((h) => !h.negated).map((h) => h.entry.id));
  const gone = new Set(p.titles.filter((h) => h.negated).map((h) => h.entry.id));
  const old = state.facts.titles?.value ?? [];
  if (said.length === 0 && gone.size === 0) return null;
  const base = said.length > 0 ? (merge ? [...old, ...said] : said) : old;
  const next = uniq(base)
    .filter((id) => !gone.has(id))
    .slice(-5);
  if (same(next, old)) return null;
  const from = uniq(p.titles.flatMap((h) => [h.first, h.last]));
  return { key: 'titles', value: next.length > 0 ? next : null, from };
}

function modesOf(p: Parts, old: readonly Mode[] | undefined, placed: boolean, adding: boolean) {
  const said = p.modes.said;
  if (said.length > 0) {
    const remoteAndPlace = said.length === 1 && said[0] === 'remote' && placed && adding;
    return remoteAndPlace ? [...ALL_MODES] : said;
  }
  if (p.modes.negated.length > 0) return ALL_MODES.filter((m) => !p.modes.negated.includes(m));
  if (p.modes.anywhere) return [...ALL_MODES];
  return old ?? (placed ? (['hybrid', 'onsite'] as Mode[]) : null);
}

function whereChange(
  p: Parts,
  state: StartState,
  merge: boolean,
  adding: boolean,
): ReadChange | null {
  const w = p.where;
  const named = w.places.length > 0 || w.states.length > 0;
  const touched = named || w.dropPlaces.length > 0 || w.dropStates.length > 0;
  const modeSaid = p.modes.said.length + p.modes.negated.length > 0 || p.modes.anywhere;
  if (!touched && !modeSaid) return null;
  const old = state.facts.where?.value;
  const modes = modesOf(p, old?.modes, named, adding);
  if (modes === null || modes.length === 0) return null;
  const everywhere = p.modes.anywhere && !named;
  const keepOld = !named && !everywhere;
  const oldIds = keepOld || merge ? (old?.places ?? []) : [];
  const places = uniq([...oldIds.map((x) => x.placeId), ...w.places.map((x) => x.id)])
    .filter((id) => !w.dropPlaces.includes(id))
    .slice(0, 5)
    .map(
      (placeId) => oldIds.find((x) => x.placeId === placeId) ?? { placeId, radiusKm: 50 as const },
    );
  const oldStates = keepOld || merge ? (old?.states ?? []) : [];
  const states = uniq([...oldStates, ...w.states])
    .filter((s) => !w.dropStates.includes(s))
    .slice(0, 5);
  const value = { modes, places, states } as NonNullable<StartState['facts']['where']>['value'];
  if (same(value, old)) return null;
  return { key: 'where', value, from: [...w.from, ...p.modes.from] };
}

function workTypeChange(p: Parts, state: StartState): ReadChange | null {
  const { said, negated } = p.workTypes;
  const core: WorkType[] = ['permanent', 'contract'];
  const next: WorkType[] =
    said.length > 0
      ? WORK_TYPES.filter((t) => said.includes(t))
      : negated.some((t) => core.includes(t))
        ? core.filter((t) => !negated.includes(t))
        : [];
  if (next.length === 0 || same(next, state.facts.workType?.value)) return null;
  return { key: 'workType', value: next, from: p.workTypes.from };
}

const when = (cond: boolean, c: ReadChange): ReadChange[] => (cond ? [c] : []);

export function assemble(p: Parts, state: StartState, text: string): ReadChange[] {
  const lower = new Set(p.tokens.map((t) => t.w));
  const merge = [...ADDING_WORDS].some((w) => lower.has(w)) && !lower.has('instead');
  const adding = [...ADDING_WORDS].some((w) => lower.has(w));
  void text;
  const out: ReadChange[] = [];
  const push = (c: ReadChange | null): void => {
    if (c !== null) out.push(c);
  };
  push(titleChange(p, state, merge));
  push(whereChange(p, state, merge, adding));
  const level = p.level.level;
  if (level !== null && level !== state.facts.level?.value) {
    out.push({ key: 'level', value: level, from: p.level.from });
  }
  if (p.pay !== null && !same(p.pay, state.facts.lowestPay?.value)) {
    out.push({ key: 'lowestPay', value: p.pay, from: p.payFrom });
  }
  push(workTypeChange(p, state));
  const { facts } = p.elig;
  const from = p.eligFrom;
  const has = <K extends keyof typeof facts>(k: K): boolean =>
    facts[k] !== undefined && !same(facts[k], state.facts[k]?.value);
  if (has('needsSponsorship') && facts.needsSponsorship !== undefined) {
    out.push({ key: 'needsSponsorship', value: facts.needsSponsorship, from });
  }
  if (has('usPerson') && facts.usPerson !== undefined) {
    out.push({ key: 'usPerson', value: facts.usPerson, from });
  }
  if (has('clearance') && facts.clearance !== undefined) {
    out.push({ key: 'clearance', value: facts.clearance, from });
  }
  return out;
}

const YES = /^(?:yes|yeah|yep|yup|sure|correct|i do|i am|i have|yes i do|yes i am)\W*$/u;
const NO = /^(?:no|nope|nah|i do not|i don't|i dont|i am not|i'm not|no i don't|no i do not)\W*$/u;
const BARE_PAY = /^\$?\s?(\d{1,3}(?:,\d{3})+|\d{5,7})\W*$/u;

/** A bare "yes", "no" or number answers the question that is open; with none open it means nothing. */
export function answerOpenQuestion(text: string, state: StartState): ReadChange | null {
  const open = state.asked.at(-1);
  if (open === undefined || state.facts[open] !== undefined || state.skipped.includes(open)) {
    return null;
  }
  const t = text.trim().toLowerCase().replace(/’/gu, "'");
  const yes = YES.test(t);
  if (!yes && !NO.test(t)) return pay(open, t);
  if (open === 'needsSponsorship' || open === 'usPerson')
    return { key: open, value: yes, from: [0] };
  return open === 'clearance' ? { key: open, value: yes ? 'held' : 'none', from: [0] } : null;
}

function pay(open: string, t: string): ReadChange | null {
  const m = open === 'lowestPay' ? BARE_PAY.exec(t) : null;
  const amount = Number(m?.[1]?.replaceAll(',', ''));
  if (!Number.isFinite(amount) || amount < 10_000 || amount > 5_000_000) return null;
  return { key: 'lowestPay', value: { amount, period: 'year', currency: 'USD' }, from: [0] };
}
