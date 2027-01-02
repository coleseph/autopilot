/**
 * Adding up the start page's count (T-865 D1, D4, D5). The database sorts the open roles into
 * classes and counts each class; this file decides, for each class, whether it fits, depends or is
 * out, with `judge` and nothing else. Pure: no clock, no I/O. The rule of doc 21 section 4 therefore
 * exists once.
 *
 * What a visitor says about sponsorship, citizenship, clearance, level or work type is never in the
 * query: only titles, places and pay are. It is used here, on the classes that come back.
 */
import {
  DEPEND_FACTS,
  yearlyPay,
  type FactSet,
  type StartCounts,
  type StartFacts,
  type StartLevel,
  type StartPay,
  type Widening,
} from '@autopilot/contracts';
import { LADDER_WORDS } from './lexicon.data.js';
import { stem, type StartLexicon, type TitleEntry } from './lexicon.js';
import { judge, type StartRole } from './table.js';

export type PayBucket = 'none' | 'wish' | 'lowered' | 'below';

/** One group of open roles that look the same to the table, and how many there are. */
export interface StartClass {
  readonly titleId: string;
  readonly level: StartLevel | 'intern' | null;
  readonly workType: StartRole['workType'];
  readonly refusesSponsor: boolean;
  readonly needsUsPerson: boolean;
  readonly needsClearance: boolean;
  readonly mode: 'remote' | 'hybrid' | 'onsite' | null;
  readonly remoteUs: boolean;
  readonly inUs: boolean;
  /** The role lies in one of the states that the visitor named. */
  readonly inState: boolean;
  /** In the circles as asked, in the next radius only, or in neither. */
  readonly ring: 'inner' | 'outer' | 'out';
  readonly pay: PayBucket;
  readonly n: number;
}

type Mode = NonNullable<StartClass['mode']>;

/** How the question is asked: the facts, as changed by one widening. */
interface Ask {
  readonly facts: StartFacts;
  readonly modes: readonly Mode[];
  readonly hasWhere: boolean;
  readonly named: boolean;
  readonly outer: boolean;
  readonly titles: ReadonlySet<string>;
}

function baseAsk(facts: StartFacts): Ask {
  const where = facts.where?.value;
  return {
    facts,
    modes: where?.modes ?? [],
    hasWhere: where !== undefined,
    named: (where?.places.length ?? 0) + (where?.states.length ?? 0) > 0,
    outer: false,
    titles: new Set(facts.titles?.value ?? []),
  };
}

function widened(ask: Ask, w: Widening): Ask {
  switch (w.kind) {
    case 'add_remote':
      return { ...ask, modes: [...ask.modes, 'remote'] };
    case 'add_hybrid':
      return { ...ask, modes: [...ask.modes, 'hybrid'] };
    case 'add_onsite':
      return { ...ask, modes: [...ask.modes, 'onsite'] };
    case 'wider_radius':
      return { ...ask, outer: true };
    case 'lower_pay':
      return { ...ask, facts: { ...ask.facts, lowestPay: lowestPayOf(ask.facts, w.pay) } };
    case 'similar_titles':
      return { ...ask, titles: new Set([...ask.titles, ...w.titles]) };
  }
}

const lowestPayOf = (facts: StartFacts, pay: StartPay): NonNullable<StartFacts['lowestPay']> => ({
  value: pay,
  origin: facts.lowestPay?.origin ?? 'tapped',
  confirmed: true,
});

/** Where a class lies, decided from its columns (D4). */
function placed(c: StartClass, ask: Ask): boolean {
  return ask.modes.some((mode) => {
    if (mode === 'remote') return c.mode === 'remote' && c.remoteUs;
    if (c.mode !== mode) return false;
    if (!ask.named) return c.inUs;
    return c.ring === 'inner' || (ask.outer && c.ring === 'outer') || c.inState;
  });
}

interface Figures {
  readonly wish: number | null;
  readonly lowered: number | null;
}

/** A role for `judge`: the bucket of its pay stands for a number on the right side of each floor. */
function roleOf(c: StartClass, f: Figures): StartRole {
  const payTop = { none: null, wish: f.wish, lowered: f.lowered ?? 0, below: 0 }[c.pay];
  return {
    level: c.level,
    payTopYearly: payTop,
    payCurrency: payTop === null ? null : 'USD',
    workType: c.workType,
    refusesSponsorship: c.refusesSponsor,
    needsUsPerson: c.needsUsPerson,
    needsClearance: c.needsClearance,
  };
}

interface Tally {
  fits: number;
  depends: number;
  statingPay: number;
  undecided: Partial<Record<FactSet, number>>;
}

function tally(classes: readonly StartClass[], ask: Ask, f: Figures): Tally {
  const out: Tally = { fits: 0, depends: 0, statingPay: 0, undecided: {} };
  for (const c of classes) {
    if (!ask.titles.has(c.titleId) || !placed(c, ask)) continue;
    const v = judge(roleOf(c, f), ask.facts);
    if (v.is === 'fits') {
      out.fits += c.n;
      if (c.pay !== 'none') out.statingPay += c.n;
    } else if (v.is === 'depends') {
      out.depends += c.n;
      if (v.on.length <= 2) {
        const key = [...v.on]
          .sort((a, b) => DEPEND_FACTS.indexOf(a) - DEPEND_FACTS.indexOf(b))
          .join('+') as FactSet;
        out.undecided[key] = (out.undecided[key] ?? 0) + c.n;
      }
    }
  }
  return out;
}

/** The roles of this ask that fit, class by class, to compare two asks. */
function fitting(classes: readonly StartClass[], ask: Ask, f: Figures): Map<StartClass, number> {
  const out = new Map<StartClass, number>();
  for (const c of classes)
    if (ask.titles.has(c.titleId) && placed(c, ask) && judge(roleOf(c, f), ask.facts).is === 'fits')
      out.set(c, c.n);
  return out;
}

const figuresOf = (facts: StartFacts, widenings: readonly Widening[]): Figures => {
  const lower = widenings.find((w) => w.kind === 'lower_pay');
  return {
    wish: facts.lowestPay ? yearlyPay(facts.lowestPay.value) : null,
    lowered: lower?.kind === 'lower_pay' ? yearlyPay(lower.pay) : null,
  };
};

/**
 * Whether one role, as the facts stand now, is counted as fitting: the same rule as the count, so a
 * sample job is never one that the number left out (D6). `role` is a class of one.
 */
export function fitsNow(
  role: StartClass,
  facts: StartFacts,
  widenings: readonly Widening[],
): boolean {
  const ask = baseAsk(facts);
  return (
    ask.titles.has(role.titleId) &&
    placed(role, ask) &&
    judge(roleOf(role, figuresOf(facts, widenings)), facts).is === 'fits'
  );
}

/**
 * `StartCounts` for the classes of one query. Each number is exact; the caller stops it at 10,000
 * when it is shown. A widening adds the roles that fit with it and do not fit now.
 */
export function countStart(
  classes: readonly StartClass[],
  facts: StartFacts,
  widenings: readonly Widening[],
): StartCounts {
  const f = figuresOf(facts, widenings);
  const now = baseAsk(facts);
  const base = tally(classes, now, f);
  const fitsNow = fitting(classes, now, f);
  const adds = widenings.map((offer) => {
    const more = fitting(classes, widened(now, offer), f);
    let adds = 0;
    for (const [c, n] of more) if (!fitsNow.has(c)) adds += n;
    return { offer, adds };
  });
  return {
    fits: base.fits,
    depends: base.depends,
    undecided: base.undecided,
    fitsStatingPay: base.statingPay,
    widenings: adds,
  };
}

/** Words of a title that say what it is: not a ladder word, not a joining word. */
const contentOf = (name: string, normalize: (s: string) => string): string[] =>
  normalize(name)
    .split(' ')
    .filter((w) => w !== '' && !LADDER_WORDS.has(w) && !JOINING.has(w))
    .map(stem);
const JOINING = new Set(['of', 'and', 'the', 'a', 'an', 'for', 'to', 'in', 'at', 'with']);
const MAX_SIMILAR = 8;

/**
 * The canonical titles of the same family that share a content word with one of the visitor's,
 * at most 8: by shared words, then by name (D5). The answer offers the 3 that add the most.
 */
export function similarTitles(
  lex: Pick<StartLexicon, 'titles' | 'normalize'>,
  titleIds: readonly string[],
): string[] {
  const all = new Map<string, TitleEntry>();
  for (const e of lex.titles.values()) all.set(e.id, e);
  const mine = titleIds.flatMap((id) => {
    const e = all.get(id);
    return e === undefined ? [] : [e];
  });
  const families = new Set(mine.map((e) => e.family).filter((f): f is string => f != null));
  const words = new Set(mine.flatMap((e) => contentOf(e.name, lex.normalize)));
  const have = new Set(titleIds);
  const scored: { id: string; name: string; shared: number }[] = [];
  for (const e of all.values()) {
    if (have.has(e.id) || e.family == null || !families.has(e.family)) continue;
    const shared = new Set(contentOf(e.name, lex.normalize).filter((w) => words.has(w))).size;
    if (shared > 0) scored.push({ id: e.id, name: e.name, shared });
  }
  scored.sort(
    (a, b) => b.shared - a.shared || a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
  );
  return scored.slice(0, MAX_SIMILAR).map((s) => s.id);
}
