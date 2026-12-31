import { describe, expect, it } from 'vitest';
import {
  applyWidening,
  declineWidening,
  EMPTY_START_STATE,
  markAsked,
  possibleWidenings,
  removeFact,
  setFact,
  skipFact,
} from './state.js';

const said = { origin: 'said', confirmed: false } as const;
const A = '3f0c8f5e-5d6b-4e0a-9c1a-0d9a6c2f1b11';
const B = '4f0c8f5e-5d6b-4e0a-9c1a-0d9a6c2f1b12';
const C = '5f0c8f5e-5d6b-4e0a-9c1a-0d9a6c2f1b13';
const P = '6f0c8f5e-5d6b-4e0a-9c1a-0d9a6c2f1b14';

describe('T-864 state', () => {
  it('setting a fact takes it out of skipped; removing it leaves asked alone', () => {
    let s = skipFact(EMPTY_START_STATE, 'level');
    expect(s).toMatchObject({ asked: ['level'], skipped: ['level'] });
    s = setFact(s, 'level', { ...said, value: 'senior' });
    expect(s.skipped).toEqual([]);
    expect(s.asked).toEqual(['level']);
    s = removeFact(s, 'level');
    expect(s.facts).toEqual({});
    expect(s.asked).toEqual(['level']);
  });

  it('returns new states and never repeats a list entry', () => {
    const s = markAsked(markAsked(EMPTY_START_STATE, ['level']), ['level', 'usPerson']);
    expect(s.asked).toEqual(['level', 'usPerson']);
    expect(EMPTY_START_STATE.asked).toEqual([]);
    expect(declineWidening(declineWidening(s, 'add_remote'), 'add_remote').declined).toEqual([
      'add_remote',
    ]);
  });
});

describe('T-864 widenings: the title limit', () => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(
    (c, i) => `${String(i)}f0c8f5e-5d6b-4e0a-9c1a-0d9a6c2f1b1${c.length}`,
  );
  const similar = ids.slice(0, 6);

  it.each([0, 1, 2, 3, 4, 5])(
    'with %i titles, an offer carries no more than fit, and applying it sets all of it',
    (n) => {
      const have = ids
        .slice(6 - 0, 6 - 0)
        .concat(
          Array.from(
            { length: n },
            (_, i) => `${String(i + 1)}1111111-5d6b-4e0a-9c1a-0d9a6c2f1b11`,
          ),
        );
      const state = setFact(EMPTY_START_STATE, 'titles', { ...said, value: have });
      const offers = possibleWidenings(
        state.facts,
        similar.map((_, i) => `${String(i)}9999999-5d6b-4e0a-9c1a-0d9a6c2f1b11`),
      ).filter((w) => w.kind === 'similar_titles');
      if (n === 5) {
        expect(offers).toEqual([]);
        return;
      }
      for (const offer of offers) {
        expect(offer.titles.length).toBeLessThanOrEqual(5 - n);
        const next = applyWidening(state, offer);
        const set = next.facts.titles?.value ?? [];
        for (const t of offer.titles) expect(set).toContain(t);
        expect(set.length).toBeLessThanOrEqual(5);
      }
    },
  );
});

describe('T-864 widenings', () => {
  const base = setFact(setFact(EMPTY_START_STATE, 'titles', { ...said, value: [A] }), 'where', {
    ...said,
    value: { modes: ['remote'], places: [{ placeId: P, radiusKm: 50 }], states: [] },
  });
  const withPay = setFact(base, 'lowestPay', {
    ...said,
    value: { amount: 150_000, period: 'year', currency: 'USD' },
  });

  it('lists only the widenings that make sense', () => {
    expect(possibleWidenings(base.facts).map((w) => w.kind)).toEqual([
      'add_hybrid',
      'add_onsite',
      'wider_radius',
    ]);
    const noPlace = setFact(base, 'where', {
      ...said,
      value: { modes: ['remote'], places: [], states: [] },
    });
    expect(possibleWidenings(noPlace.facts)).toEqual([]);
    const anywhere = setFact(base, 'where', {
      ...said,
      value: {
        modes: ['remote', 'hybrid', 'onsite'],
        places: [{ placeId: P, radiusKm: 160 }],
        states: [],
      },
    });
    expect(possibleWidenings(anywhere.facts)).toEqual([]);
    expect(possibleWidenings(EMPTY_START_STATE.facts)).toEqual([]);
  });

  it('a state alone is a place: hybrid and on-site are offered, a wider radius is not (T-866 section 3)', () => {
    const texas = setFact(base, 'where', {
      ...said,
      value: { modes: ['remote'], places: [], states: ['US-TX'] },
    });
    expect(possibleWidenings(texas.facts).map((w) => w.kind)).toEqual(['add_hybrid', 'add_onsite']);
    const both = setFact(base, 'where', {
      ...said,
      value: { modes: ['remote', 'hybrid', 'onsite'], places: [], states: ['US-TX'] },
    });
    expect(possibleWidenings(both.facts)).toEqual([]);
  });

  it('lowers pay by 10% rounded down, hourly to the dollar; offers similar titles not already held', () => {
    expect(possibleWidenings(withPay.facts).find((w) => w.kind === 'lower_pay')).toEqual({
      kind: 'lower_pay',
      pay: { amount: 135_000, period: 'year', currency: 'USD' },
    });
    const hourly = setFact(base, 'lowestPay', {
      ...said,
      value: { amount: 41, period: 'hour', currency: 'USD' },
    });
    expect(possibleWidenings(hourly.facts).find((w) => w.kind === 'lower_pay')).toMatchObject({
      pay: { amount: 36 },
    });
    expect(possibleWidenings(base.facts, [A, B, B, C]).at(-1)).toEqual({
      kind: 'similar_titles',
      titles: [B, C],
    });
  });

  it('applying a widening sets the fact as tapped and confirmed', () => {
    const r = applyWidening(base, { kind: 'add_hybrid' });
    expect(r.facts.where).toEqual({
      origin: 'tapped',
      confirmed: true,
      value: { modes: ['remote', 'hybrid'], places: [{ placeId: P, radiusKm: 50 }], states: [] },
    });
    expect(
      applyWidening(base, { kind: 'wider_radius', radiusKm: 100 }).facts.where?.value.places,
    ).toEqual([{ placeId: P, radiusKm: 100 }]);
    expect(
      applyWidening(withPay, {
        kind: 'lower_pay',
        pay: { amount: 135_000, period: 'year', currency: 'USD' },
      }).facts.lowestPay?.value.amount,
    ).toBe(135_000);
    expect(
      applyWidening(base, { kind: 'similar_titles', titles: [B] }).facts.titles?.value,
    ).toEqual([A, B]);
    expect(applyWidening(EMPTY_START_STATE, { kind: 'add_remote' })).toBe(EMPTY_START_STATE);
  });
});
