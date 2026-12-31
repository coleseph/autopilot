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

const remoteAndPlace = (p: Parts, placed: boolean, adding: boolean): boolean =>
  p.modes.said.length === 1 && p.modes.said[0] === 'remote' && placed && adding;

function modesOf(
  p: Parts,
  old: readonly Mode[] | undefined,
  placed: boolean,
  adding: boolean,
): Mode[] | null {
  if (p.modes.said.length > 0)
    return remoteAndPlace(p, placed, adding) ? [...ALL_MODES] : p.modes.said;
  if (p.modes.negated.length > 0) return ALL_MODES.filter((m) => !p.modes.negated.includes(m));
  if (p.modes.anywhere) return [...ALL_MODES];
  if (old !== undefined) return [...old];
  return placed ? ['hybrid', 'onsite'] : null;
}

type OldPlace = { readonly placeId: string; readonly radiusKm: 25 | 50 | 100 | 160 };

function placeList(old: readonly OldPlace[], w: Parts['where'], base: boolean): OldPlace[] {
  const kept = base ? old : [];
  const ids = uniq([...kept.map((x) => x.placeId), ...w.places.map((x) => x.id)])
    .filter((id) => !w.dropPlaces.includes(id))
    .slice(0, 5);
  return ids.map((id) => kept.find((x) => x.placeId === id) ?? { placeId: id, radiusKm: 50 });
}

function stateList(old: readonly string[], w: Parts['where'], base: boolean): string[] {
  return uniq([...(base ? old : []), ...w.states])
    .filter((s) => !w.dropStates.includes(s))
    .slice(0, 5);
}

function oldWhere(state: StartState) {
  const value = state.facts.where?.value;
  return {
    value,
    modes: value?.modes,
    places: value?.places ?? [],
    states: value?.states ?? [],
  };
}

/** Did the message say anything about where, a place or a mode? */
function saysWhere(p: Parts): boolean {
  const w = p.where;
  const places = w.places.length + w.states.length + w.dropPlaces.length + w.dropStates.length;
  return places + p.modes.said.length + p.modes.negated.length > 0 || p.modes.anywhere;
}

function whereChange(
  p: Parts,
  state: StartState,
  merge: boolean,
  adding: boolean,
): ReadChange | null {
  if (!saysWhere(p)) return null;
  const w = p.where;
  const named = w.places.length > 0 || w.states.length > 0;
  const old = oldWhere(state);
  const modes = modesOf(p, old.modes, named, adding);
  if (modes === null || modes.length === 0) return null;
  const base = merge || (!named && !p.modes.anywhere);
  const value = {
    modes,
    places: placeList(old.places, w, base),
    states: stateList(old.states, w, base),
  } as NonNullable<StartState['facts']['where']>['value'];
  return same(value, old.value)
    ? null
    : { key: 'where', value, from: [...w.from, ...p.modes.from] };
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

function levelChange(p: Parts, state: StartState): ReadChange | null {
  const level = p.level.level;
  if (level === null || level === state.facts.level?.value) return null;
  return { key: 'level', value: level, from: p.level.from };
}

function payChange(p: Parts, state: StartState): ReadChange | null {
  if (p.pay === null || same(p.pay, state.facts.lowestPay?.value)) return null;
  return { key: 'lowestPay', value: p.pay, from: p.payFrom };
}

const ELIGIBILITY = ['needsSponsorship', 'usPerson', 'clearance'] as const;

function eligibilityChanges(p: Parts, state: StartState): ReadChange[] {
  const out: ReadChange[] = [];
  for (const key of ELIGIBILITY) {
    const value = p.elig.facts[key];
    if (value !== undefined && !same(value, state.facts[key]?.value)) {
      out.push({ key, value, from: p.eligFrom } as ReadChange);
    }
  }
  return out;
}

export function assemble(p: Parts, state: StartState): ReadChange[] {
  const typed = new Set(p.tokens.map((t) => t.w));
  const adding = [...ADDING_WORDS].some((w) => typed.has(w));
  const merge = adding && !typed.has('instead');
  const single = [
    titleChange(p, state, merge),
    whereChange(p, state, merge, adding),
    levelChange(p, state),
    payChange(p, state),
    workTypeChange(p, state),
  ];
  return [...single.filter((c): c is ReadChange => c !== null), ...eligibilityChanges(p, state)];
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
  if (!yes && !NO.test(t)) return barePay(open, t);
  if (open === 'needsSponsorship' || open === 'usPerson')
    return { key: open, value: yes, from: [0] };
  return open === 'clearance' ? { key: open, value: yes ? 'held' : 'none', from: [0] } : null;
}

function barePay(open: string, t: string): ReadChange | null {
  const m = open === 'lowestPay' ? BARE_PAY.exec(t) : null;
  const amount = Number(m?.[1]?.replaceAll(',', ''));
  if (!Number.isFinite(amount) || amount < 10_000 || amount > 5_000_000) return null;
  return { key: 'lowestPay', value: { amount, period: 'year', currency: 'USD' }, from: [0] };
}
