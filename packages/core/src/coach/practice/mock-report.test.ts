import { describe, expect, it } from 'vitest';
import { mockReport, REPORT_DIMENSIONS, type MockAnswer } from './mock-report.js';
import type { Judgement, SpokenWord } from './rubric.js';

const none = { present: false, quote: '' };
const q = (quote: string) => ({ present: true, quote });
const WORDS = (n: number): string =>
  Array.from({ length: n }, (_, i) => `word${String(i)}`).join(' ');
/** A typed answer of about 160 words, so that its length is in the best band. */
const LONG = `I ran the migration for our team. ${WORDS(150)}. We cut the run time by 40 percent.`;
const full: Judgement = {
  star: {
    situation: q('I ran the migration for our team'),
    task: q('I ran the migration for our team'),
    action: q('I ran the migration for our team'),
    result: q('We cut the run time by 40 percent'),
  },
  specificity: 'very_specific',
  specificityQuotes: [],
  measurableResult: q('We cut the run time by 40 percent'),
  relevance: 'on_topic',
};
const answer = (key: string, text: string, judgement: Judgement | null): MockAnswer => ({
  questionKey: key,
  text,
  judgement,
});

describe('the report of a full practice interview (T-848 D7)', () => {
  it('says nothing stands out when fewer than two dimensions lose anything', () => {
    const r = mockReport('text', [answer('pack:a', LONG, full), answer('pack:b', LONG, full)]);
    expect(r.nothingStandsOut).toBe(true);
    expect(r.workOn).toEqual([]);
    expect(r.practiseKeys).toHaveLength(2);
    expect(r.everythingElse.clearStructure).toEqual({ clear: 2, of: 2 });
  });

  it('names the two dimensions that lose the most, with a quote, a tip and the question to practise', () => {
    const weak: Judgement = {
      ...full,
      star: { ...full.star, result: none, situation: none },
      measurableResult: none,
      specificity: 'vague',
      specificityQuotes: ['I ran the migration for our team'],
    };
    const r = mockReport('text', [
      answer('pack:a', LONG, full),
      answer('pack:b', 'I ran the migration for our team. It went fine.', weak),
    ]);
    expect(r.nothingStandsOut).toBe(false);
    expect(r.workOn).toHaveLength(2);
    const dims = r.workOn.map((w) => w.dimension);
    expect(new Set(dims).size).toBe(2);
    for (const w of r.workOn) {
      expect(REPORT_DIMENSIONS).toContain(w.dimension);
      expect(w.questionKey).toBe('pack:b');
      expect(w.turn).toBe(1);
      expect(w.tip.length).toBeGreaterThan(10);
    }
    expect(dims).toEqual(['evidence', 'length']);
    expect(r.workOn[0]?.quote).toBe('I ran the migration for our team.');
    expect(r.workOn[1]?.quote).toBe('I ran the migration for our team.');
    expect(r.practiseKeys[0]).toBe('pack:b');
  });

  it('quotes only a sentence that passed the screen, and counts nothing as missing when one was left out', () => {
    const text = 'I ran the migration. As a veteran I led a unit. It went fine.';
    const r = mockReport('text', [
      answer('pack:a', text, { ...full, star: { ...full.star, result: none } }),
    ]);
    for (const w of r.workOn) expect(w.quote ?? '').not.toContain('veteran');
    expect(r.workOn.find((w) => w.dimension === 'structure')).toBeUndefined();
    expect(r.everythingElse.clearStructure.of).toBe(0);
  });

  it('counts a model that gave nothing as not judged, and reports length and pace for a spoken answer', () => {
    const words: SpokenWord[] = Array.from({ length: 200 }, (_, i) => ({
      text: `w${String(i)}`,
      startMs: i * 400,
      endMs: i * 400 + 300,
      kind: 'word',
    }));
    const r = mockReport('voice', [{ questionKey: 'pack:a', text: LONG, words, judgement: null }]);
    expect(r.everythingElse.wordsPerMinute).toBe(150);
    expect(r.everythingElse.clearStructure).toEqual({ clear: 0, of: 0 });
    expect(r.answers).toBe(1);
  });

  it('T-848 AC 3: leaves out answers with no text, and has no field for fillers, a total score or voice', () => {
    const r = mockReport('text', [answer('pack:a', '   ', null), answer('pack:b', LONG, full)]);
    expect(r.answers).toBe(1);
    expect(r.everythingElse.longestWords).toBe(r.everythingElse.shortestWords);
    const keys = JSON.stringify(Object.keys(r)) + JSON.stringify(Object.keys(r.everythingElse));
    for (const banned of ['filler', 'score', 'accent', 'voice', 'confident', 'mood', 'look'])
      expect(keys).not.toContain(banned);
    expect(mockReport('text', []).answers).toBe(0);
  });
});
