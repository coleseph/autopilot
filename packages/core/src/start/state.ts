/** The few functions that change a `StartState` (T-864 section 1). Each returns a new state. */
import {
  RADII_KM,
  type FactKey,
  type StartFacts,
  type StartState,
  type Widening,
  type WideningKind,
} from '@autopilot/contracts';

export const EMPTY_START_STATE: StartState = {
  v: 1,
  facts: {},
  asked: [],
  skipped: [],
  declined: [],
};

const add = <T>(list: readonly T[], item: T): T[] =>
  list.includes(item) ? [...list] : [...list, item];

/** Setting a fact takes it out of `skipped`. */
export function setFact<K extends keyof StartFacts>(
  state: StartState,
  key: K,
  value: NonNullable<StartFacts[K]>,
): StartState {
  return {
    ...state,
    facts: { ...state.facts, [key]: value },
    skipped: state.skipped.filter((k) => k !== key),
  };
}

/** Removing a fact leaves `asked` alone, so a fact removed in the panel is not asked for again. */
export function removeFact(state: StartState, key: keyof StartFacts): StartState {
  const rest = Object.entries(state.facts).filter(([k]) => k !== key);
  return { ...state, facts: Object.fromEntries(rest) };
}

/** The picker put these questions. */
export function markAsked(state: StartState, keys: readonly FactKey[]): StartState {
  return { ...state, asked: keys.reduce((acc, k) => add(acc, k), [...state.asked]) };
}

export function skipFact(state: StartState, key: FactKey): StartState {
  return { ...state, asked: add(state.asked, key), skipped: add(state.skipped, key) };
}

export function declineWidening(state: StartState, kind: WideningKind): StartState {
  return { ...state, declined: add(state.declined, kind) };
}

/** Next step of RADII_KM above `km`, or null at the top. */
function nextRadius(km: number): (typeof RADII_KM)[number] | null {
  return RADII_KM.find((r) => r > km) ?? null;
}

/** Lowered by 10%, rounded down to $5,000 a year or $1 an hour. */
function lowered(pay: { amount: number; period: 'year' | 'hour' }): number {
  const raw = pay.amount * 0.9;
  return pay.period === 'year' ? Math.floor(raw / 5_000) * 5_000 : Math.floor(raw);
}

type Where = NonNullable<StartFacts['where']>['value'];

function whereWidenings(where: Where): Widening[] {
  const out: Widening[] = [];
  if (!where.modes.includes('remote')) out.push({ kind: 'add_remote' });
  if (where.places.length === 0 && where.states.length === 0) return out;
  if (!where.modes.includes('hybrid')) out.push({ kind: 'add_hybrid' });
  if (!where.modes.includes('onsite')) out.push({ kind: 'add_onsite' });
  if (where.places.length === 0) return out;
  const next = nextRadius(Math.min(...where.places.map((p) => p.radiusKm)));
  if (next !== null) out.push({ kind: 'wider_radius', radiusKm: next });
  return out;
}

function payWidenings(pay: NonNullable<StartFacts['lowestPay']>['value']): Widening[] {
  const amount = lowered(pay);
  return amount > 0 && amount < pay.amount ? [{ kind: 'lower_pay', pay: { ...pay, amount } }] : [];
}

/** Most titles a person can hold; an offer never carries more than fit. */
const MAX_TITLES = 5;

/** The widenings that make sense for these facts. T-865 counts them. */
export function possibleWidenings(
  facts: StartFacts,
  similarTitles: readonly string[] = [],
): Widening[] {
  const have = new Set(facts.titles?.value ?? []);
  const room = Math.max(0, MAX_TITLES - have.size);
  const titles = [...new Set(similarTitles)]
    .filter((t) => !have.has(t))
    .slice(0, Math.min(3, room));
  return [
    ...(facts.where ? whereWidenings(facts.where.value) : []),
    ...(facts.lowestPay ? payWidenings(facts.lowestPay.value) : []),
    ...(titles.length > 0 ? [{ kind: 'similar_titles' as const, titles }] : []),
  ];
}

const TAPPED = { origin: 'tapped', confirmed: true } as const;
const MODE_OF = { add_remote: 'remote', add_hybrid: 'hybrid', add_onsite: 'onsite' } as const;

function withWhere(state: StartState, change: (where: Where) => Where): StartState {
  const where = state.facts.where?.value;
  return where ? setFact(state, 'where', { ...TAPPED, value: change(where) }) : state;
}

/** Sets the fact as tapped and confirmed. */
export function applyWidening(state: StartState, widening: Widening): StartState {
  switch (widening.kind) {
    case 'add_remote':
    case 'add_hybrid':
    case 'add_onsite': {
      const mode = MODE_OF[widening.kind];
      return withWhere(state, (w) => ({ ...w, modes: add(w.modes, mode) }));
    }
    case 'wider_radius':
      return withWhere(state, (w) => ({
        ...w,
        places: w.places.map((p) =>
          p.radiusKm < widening.radiusKm ? { ...p, radiusKm: widening.radiusKm } : p,
        ),
      }));
    case 'lower_pay':
      return setFact(state, 'lowestPay', { ...TAPPED, value: widening.pay });
    case 'similar_titles': {
      const have = state.facts.titles?.value ?? [];
      const titles = [...new Set([...have, ...widening.titles])].slice(0, MAX_TITLES);
      return setFact(state, 'titles', { ...TAPPED, value: titles });
    }
  }
}
