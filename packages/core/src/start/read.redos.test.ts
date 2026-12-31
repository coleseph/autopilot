import { describe, expect, it } from 'vitest';
import { buildLexicon, type PlaceRow, type TitleRow } from './lexicon.js';
import { uuidFor, testLexicon } from './read.fixtures.js';
import { EMPTY_START_STATE } from './state.js';
import { readByRules } from './read.js';

/**
 * The bound is far above what the reader needs (a few milliseconds) and far below what a backtracking
 * reader costs on these inputs (seconds), so a busy shared runner cannot turn it red.
 */
const READ_LIMIT_MS = 250;

const WORST: readonly string[] = [
  'a'.repeat(2_000),
  'nurse '.repeat(330),
  '$1,'.repeat(660),
  '1 '.repeat(1_000),
  'not '.repeat(500),
  'remote, '.repeat(250),
  'new york '.repeat(220),
  'san francisco, ca '.repeat(120),
  'need a visa '.repeat(160),
  `${'engineer '.repeat(100)}manager`,
  'enginer '.repeat(250),
  '-'.repeat(2_000),
  'ab,'.repeat(660),
  '(('.repeat(1_000),
];

describe('T-866 section 5: a message of 2,000 characters is read in linear time (bound 250 ms)', () => {
  const lex = testLexicon();
  it.each(WORST.map((t, i) => [i, t] as const))('worst case %i', (_i, text) => {
    // The best of five: a busy shared runner slows one run, a quadratic reader slows all five.
    const times = Array.from({ length: 5 }, () => {
      const start = performance.now();
      readByRules(text.slice(0, 2_000), lex, EMPTY_START_STATE);
      return performance.now() - start;
    });
    expect(Math.min(...times)).toBeLessThan(READ_LIMIT_MS);
  });
});

describe('T-866 D2: the word lists are small and quick to build', () => {
  it('builds 60,000 titles and 17,000 places in under 3 seconds, and reads at speed', () => {
    const nouns = ['engineer', 'manager', 'analyst', 'designer', 'specialist', 'technician'];
    const heads = Array.from({ length: 10_000 }, (_, i) => `field${i.toString(36)}x`);
    const titles: TitleRow[] = [];
    for (const h of heads) {
      for (const n of nouns) titles.push({ id: uuidFor(`${h}${n}`), title: `${h} ${n}` });
    }
    const places: PlaceRow[] = Array.from({ length: 17_000 }, (_, i) => ({
      id: uuidFor(`p${i}`),
      name: `Town${i.toString(36)}`,
      asciiName: `Town${i.toString(36)}`,
      region: 'US-TX',
      country: 'US',
      population: 20_000 + i,
    }));
    const t0 = performance.now();
    const lex = buildLexicon(titles, places);
    expect(performance.now() - t0).toBeLessThan(3_000);
    expect(lex.titles.size).toBeGreaterThanOrEqual(60_000);
    const t1 = performance.now();
    readByRules('field1x engineer in town5 hybrid $150k '.repeat(40), lex, EMPTY_START_STATE);
    expect(performance.now() - t1).toBeLessThan(READ_LIMIT_MS);
  });
});
