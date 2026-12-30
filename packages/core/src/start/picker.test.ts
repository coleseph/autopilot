import {
  COUNT_STOP,
  DEPEND_FACTS,
  QUESTION_FACTS,
  WIDENING_KINDS,
  type DependFact,
  type FactSet,
  type QuestionFact,
  type StartCounts,
  type StartState,
  type Widening,
} from '@autopilot/contracts';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { pickNext } from './picker.js';
import { countRoles, exampleRoles } from './roles.fixtures.js';
import { EMPTY_START_STATE, markAsked } from './state.js';

const stop = (n: number) => Math.min(COUNT_STOP, n);
const said = { origin: 'said', confirmed: false } as const;
const PAY = { amount: 150_000, period: 'year', currency: 'USD' } as const;
const FLOOR = { lowestPay: { ...said, value: PAY } } as const;

const widening = (kind: Widening['kind']): Widening =>
  kind === 'wider_radius'
    ? { kind, radiusKm: 100 }
    : kind === 'lower_pay'
      ? { kind, pay: { ...PAY, amount: 135_000 } }
      : kind === 'similar_titles'
        ? { kind, titles: ['3f0c8f5e-5d6b-4e0a-9c1a-0d9a6c2f1b11'] }
        : { kind };

function counts(over: Partial<StartCounts> & Pick<StartCounts, 'fits' | 'depends'>): StartCounts {
  return { undecided: {}, fitsStatingPay: 0, widenings: [], ...over };
}

describe('T-864 AC 2: the picker, named cases', () => {
  const stateWith = (
    facts: StartState['facts'] = {},
    extra: Partial<StartState> = {},
  ): StartState => ({
    ...EMPTY_START_STATE,
    facts,
    ...extra,
  });

  it('the seeded example asks level and sponsorship, then the other one after an answer', () => {
    const roles = exampleRoles();
    const state = stateWith(FLOOR);
    const c = { ...countRoles(roles, FLOOR), fitsStatingPay: 0, widenings: [] };
    expect(c.fits).toBe(412);
    expect(pickNext(state, c)).toEqual({ ask: ['level', 'needsSponsorship'] });

    // "Senior" was answered, and the page put the pair.
    const after = markAsked(stateWith({ ...FLOOR, level: { ...said, value: 'senior' } }), [
      'level',
      'needsSponsorship',
    ]);
    const c2 = { ...countRoles(roles, after.facts), fitsStatingPay: 0, widenings: [] };
    expect(c2.fits).toBe(533);
    expect(pickNext(after, c2)).toEqual({ nothing: true }); // both questions used
  });

  it('one large single beats a small pair', () => {
    const c = counts({
      fits: 100,
      depends: 900,
      undecided: {
        level: 800,
        needsSponsorship: 30,
        usPerson: 30,
        'needsSponsorship+usPerson': 30,
      },
    });
    expect(pickNext(EMPTY_START_STATE, c)).toEqual({ ask: ['level', 'needsSponsorship'] }); // 800+30 = pair settles more
    const c2 = counts({
      fits: 100,
      depends: 900,
      undecided: { level: 800, needsSponsorship: 1, 'level+needsSponsorship': 0 },
    });
    // The pair would settle 801 but needsSponsorship's gain of 1 is below the threshold of 18.
    expect(pickNext(EMPTY_START_STATE, c2)).toEqual({ ask: ['level'] });
  });

  it('never asks a question whose gain is below the threshold', () => {
    const c = counts({ fits: 500, depends: 500, undecided: { level: 19, usPerson: 19 } });
    expect(pickNext(EMPTY_START_STATE, c)).toEqual({ nothing: true }); // least is 20
  });

  it('asks about pay when most roles that fit state it, with a question still free', () => {
    const c = counts({ fits: 400, depends: 100, fitsStatingPay: 200, undecided: { level: 50 } });
    expect(pickNext(EMPTY_START_STATE, c)).toEqual({ ask: ['level', 'lowestPay'] });
    const thin = { ...c, fitsStatingPay: 199 };
    expect(pickNext(EMPTY_START_STATE, thin)).toEqual({ ask: ['level'] });
    const small = counts({
      fits: 200,
      depends: 100,
      fitsStatingPay: 200,
      undecided: { level: 50 },
    });
    expect(pickNext(EMPTY_START_STATE, small)).toEqual({ ask: ['level'] });
    const onlyPay = counts({ fits: 400, depends: 0, fitsStatingPay: 400 });
    expect(pickNext(EMPTY_START_STATE, onlyPay)).toEqual({ ask: ['lowestPay'] });
  });

  it('few: no question, a widening of at least 1', () => {
    const c = counts({
      fits: 3,
      depends: 10,
      undecided: { level: 10 },
      widenings: [{ offer: widening('add_remote'), adds: 1 }],
    });
    expect(pickNext(EMPTY_START_STATE, c)).toEqual({ widen: widening('add_remote') });
    expect(pickNext(EMPTY_START_STATE, counts({ fits: 3, depends: 10 }))).toEqual({
      nothing: true,
    });
  });

  it('none: similar titles go first when they add anything', () => {
    const c = counts({
      fits: 0,
      depends: 0,
      widenings: [
        { offer: widening('add_remote'), adds: 9 },
        { offer: widening('similar_titles'), adds: 2 },
      ],
    });
    expect(pickNext(EMPTY_START_STATE, c)).toEqual({ widen: widening('similar_titles') });
    expect(pickNext({ ...EMPTY_START_STATE, declined: ['similar_titles'] }, c)).toEqual({
      widen: widening('add_remote'),
    });
  });

  it('no question free: a widening, the one that adds most, ties to the order of kinds', () => {
    const state = markAsked(EMPTY_START_STATE, ['level', 'usPerson']);
    const c = counts({
      fits: 300,
      depends: 100,
      undecided: { clearance: 80 },
      widenings: [
        { offer: widening('lower_pay'), adds: 40 },
        { offer: widening('add_hybrid'), adds: 40 },
        { offer: widening('wider_radius'), adds: 10 },
      ],
    });
    expect(pickNext(state, c)).toEqual({ widen: widening('add_hybrid') });
    // Least is 8, so the third offer (10) still counts; a fourth under 8 would not.
    expect(pickNext({ ...state, declined: ['add_hybrid', 'lower_pay'] }, c)).toEqual({
      widen: widening('wider_radius'),
    });
  });

  it('refuses a widening when the count is already stopped or would be', () => {
    const w = [{ offer: widening('add_remote'), adds: 50 }];
    expect(
      pickNext(EMPTY_START_STATE, counts({ fits: COUNT_STOP, depends: 0, widenings: w })),
    ).toEqual({ nothing: true });
    expect(pickNext(EMPTY_START_STATE, counts({ fits: 9_960, depends: 0, widenings: w }))).toEqual({
      nothing: true,
    });
  });

  it('a fact already known, asked or skipped is not asked again', () => {
    const c = counts({ fits: 500, depends: 500, undecided: { level: 400, usPerson: 300 } });
    expect(pickNext(stateWith({ level: { ...said, value: 'senior' } }), c)).toEqual({
      ask: ['usPerson'],
    });
    expect(pickNext({ ...EMPTY_START_STATE, skipped: ['level'], asked: ['level'] }, c)).toEqual({
      ask: ['usPerson'],
    });
  });
});

// A plain search over all allowed sets, written apart from the picker.
interface Cand {
  facts: DependFact[];
  settled: number;
  gains: number[];
}
const idx = (f: DependFact | undefined) => (f === undefined ? -1 : DEPEND_FACTS.indexOf(f));
const byPreference = (x: Cand, y: Cand) =>
  y.settled - x.settled ||
  y.facts.length - x.facts.length ||
  idx(x.facts[0]) - idx(y.facts[0]) ||
  idx(x.facts[1]) - idx(y.facts[1]);

function candidates(state: StartState, c: StartCounts, free: number): Cand[] {
  const open = (f: QuestionFact) =>
    state.facts[f] === undefined && !state.asked.includes(f) && !state.skipped.includes(f);
  const n = (k: string) => c.undecided[k as FactSet] ?? 0;
  const avail = DEPEND_FACTS.filter(open);
  const out: Cand[] =
    free >= 1 ? avail.map((a) => ({ facts: [a], settled: n(a), gains: [n(a)] })) : [];
  if (free < 2) return out;
  for (const a of avail) {
    for (const b of avail.filter((x) => idx(x) > idx(a))) {
      const ab = n(`${a}+${b}`);
      out.push({
        facts: [a, b],
        settled: stop(n(a) + n(b) + ab),
        gains: [stop(n(a) + ab), stop(n(b) + ab)],
      });
    }
  }
  return out;
}

function oracleWiden(state: StartState, c: StartCounts, least: number): unknown {
  const ok = c.widenings.filter((w) => !state.declined.includes(w.offer.kind) && w.adds >= least);
  // A similar-titles offer counts only if it leaves room under the stop, like any other offer.
  const similar = ok.find((w) => w.offer.kind === 'similar_titles' && c.fits + w.adds < COUNT_STOP);
  if (c.fits >= COUNT_STOP) return { nothing: true };
  if (c.fits === 0 && similar) return { widen: similar.offer };
  const room = ok
    .filter((w) => c.fits + w.adds < COUNT_STOP)
    .sort(
      (x, y) =>
        y.adds - x.adds ||
        WIDENING_KINDS.indexOf(x.offer.kind) - WIDENING_KINDS.indexOf(y.offer.kind),
    );
  return room[0] ? { widen: room[0].offer } : { nothing: true };
}

function payWanted(state: StartState, c: StartCounts): boolean {
  const used =
    [...state.asked, ...state.skipped].includes('lowestPay') || state.facts.lowestPay !== undefined;
  return !used && c.fits > 200 && 2 * c.fitsStatingPay >= c.fits;
}

function oracle(state: StartState, c: StartCounts): unknown {
  const total = stop(c.fits + c.depends);
  const few = total < 20;
  const least = few ? 1 : Math.max(5, Math.ceil(total * 0.02));
  const free = Math.max(0, 2 - state.asked.length);
  const allowed = few
    ? []
    : candidates(state, c, free)
        .filter((x) => x.gains.every((g) => g >= least))
        .sort(byPreference);
  const ask: QuestionFact[] = [...(allowed[0]?.facts ?? [])];
  if (!few && ask.length < free && payWanted(state, c)) ask.push('lowestPay');
  if (ask.length > 0) {
    return { ask: ask.sort((x, y) => QUESTION_FACTS.indexOf(x) - QUESTION_FACTS.indexOf(y)) };
  }
  return oracleWiden(state, c, least);
}

const SETS: FactSet[] = [
  ...DEPEND_FACTS,
  ...DEPEND_FACTS.flatMap((a, i) => DEPEND_FACTS.slice(i + 1).map((b) => `${a}+${b}` as FactSet)),
];
const num = fc.oneof(fc.integer({ min: 0, max: 60 }), fc.integer({ min: 0, max: 12_000 }));
const arbCounts: fc.Arbitrary<StartCounts> = fc
  .record({
    fits: num,
    depends: num,
    fitsStatingPay: num,
    undecided: fc.dictionary(fc.constantFrom(...SETS), num),
    widenings: fc.array(
      fc.record({
        offer: fc.constantFrom(...WIDENING_KINDS).map(widening),
        adds: num,
      }),
      { maxLength: 6 },
    ),
  })
  .map((c) => ({
    ...c,
    undecided: Object.fromEntries(Object.entries(c.undecided).map(([k, v]) => [k, stop(v)])),
    widenings: c.widenings.map((w) => ({ ...w, adds: stop(w.adds) })),
    fits: stop(c.fits),
    depends: stop(c.depends),
    fitsStatingPay: Math.min(stop(c.fitsStatingPay), stop(c.fits)),
  }));
const arbState: fc.Arbitrary<StartState> = fc
  .record({
    known: fc.subarray([
      'level',
      'workType',
      'needsSponsorship',
      'usPerson',
      'clearance',
      'lowestPay',
    ] as const),
    asked: fc.subarray(['titles', 'where', 'level', 'workType', 'usPerson', 'lowestPay'] as const, {
      maxLength: 3,
    }),
    skipped: fc.subarray(['level', 'usPerson', 'clearance'] as const),
    declined: fc.subarray([...WIDENING_KINDS]),
  })
  .map(({ known, asked, skipped, declined }) => ({
    v: 1 as const,
    facts: Object.fromEntries(
      known.map((k) => [
        k,
        {
          ...said,
          value:
            k === 'level'
              ? 'senior'
              : k === 'workType'
                ? ['permanent']
                : k === 'lowestPay'
                  ? PAY
                  : k === 'clearance'
                    ? 'none'
                    : true,
        },
      ]),
    ),
    asked,
    skipped,
    declined,
  }));

describe('T-864 AC 2: the picker, properties', () => {
  it('equals a plain search over all allowed sets, stopped values included', async () => {
    await fc.assert(
      fc.property(arbState, arbCounts, (s, c) => {
        expect(pickNext(s, c)).toEqual(oracle(s, c));
      }),
      { numRuns: 1_000 },
    );
  });

  it('T-864 AC 2: a similar-titles offer that would pass the stop does not hide a smaller one (seed 1482431610)', () => {
    // fast-check found this on 12-30: two similar-titles offers, the bigger one past the stop.
    const s: StartState = { v: 1, facts: {}, asked: [], skipped: [], declined: [] };
    const titles = ['3f0c8f5e-5d6b-4e0a-9c1a-0d9a6c2f1b11'];
    const c: StartCounts = {
      fits: 0,
      depends: 0,
      fitsStatingPay: 0,
      undecided: {},
      widenings: [
        { offer: { kind: 'similar_titles', titles }, adds: 10_000 },
        { offer: { kind: 'similar_titles', titles }, adds: 1 },
        { offer: { kind: 'add_remote' }, adds: 1 },
      ],
    };
    expect(pickNext(s, c)).toEqual(oracle(s, c));
    expect(pickNext(s, c)).toEqual({ widen: { kind: 'similar_titles', titles } });
  });

  it('never returns a question below the threshold, or more than two questions', async () => {
    await fc.assert(
      fc.property(arbState, arbCounts, (s, c) => {
        const next = pickNext(s, c);
        if (!('ask' in next)) return;
        expect(next.ask.length).toBeLessThanOrEqual(Math.max(0, 2 - s.asked.length));
        const least = Math.max(5, Math.ceil(0.02 * stop(c.fits + c.depends)));
        const dep = next.ask.filter((q): q is DependFact => q !== 'lowestPay');
        for (const a of dep) {
          const other = dep.find((b) => b !== a);
          const pair =
            other === undefined
              ? 0
              : (c.undecided[
                  (DEPEND_FACTS.indexOf(a) < DEPEND_FACTS.indexOf(other)
                    ? `${a}+${other}`
                    : `${other}+${a}`) as FactSet
                ] ?? 0);
          expect(stop((c.undecided[a] ?? 0) + pair)).toBeGreaterThanOrEqual(least);
        }
      }),
    );
  });

  it('gives the same answer for the same counts in another key order', async () => {
    await fc.assert(
      fc.property(arbState, arbCounts, (s, c) => {
        const reversed: StartCounts = {
          ...c,
          undecided: Object.fromEntries(Object.entries(c.undecided).reverse()),
          widenings: [...c.widenings].reverse(),
        };
        // Widenings of equal size and kind may differ in payload only in this test's own data.
        const a = pickNext(s, c);
        const b = pickNext(s, reversed);
        if ('ask' in a) expect(b).toEqual(a);
        if ('widen' in a) expect('widen' in b && b.widen.kind === a.widen.kind).toBe(true);
        if ('nothing' in a) expect(b).toEqual(a);
      }),
    );
  });

  it('stopping loses nothing: stopping first and adding later equals adding first and stopping later', async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 30_000 }), { minLength: 1, maxLength: 4 }),
        (xs) => {
          const later = stop(xs.reduce((a, b) => a + b, 0));
          const first = stop(xs.map(stop).reduce((a, b) => a + b, 0));
          expect(first).toBe(later);
        },
      ),
    );
  });
});
