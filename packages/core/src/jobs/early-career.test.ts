import { describe, expect, it } from 'vitest';
import { readEarlyCareer, yearsAsked } from './early-career.js';
import { LABELLED } from './early-career.eval.data.js';

describe('readEarlyCareer', () => {
  it.each([
    ['Software Engineering Intern', 'internship'],
    ['Software Engineer Co-op', 'co_op'],
    ['New Grad Software Engineer', 'graduate_program'],
    ['Graduate Scheme: Consulting', 'graduate_program'],
    ['Entry Level Data Analyst', 'entry_level'],
    ['Junior Product Designer', 'entry_level'],
  ])('%s is %s', (title, kind) => {
    expect(readEarlyCareer({ title }).kind).toBe(kind);
  });

  it('leaves titles alone that only look like a kind', () => {
    for (const title of [
      'Head of Internships',
      'Intern Recruiter',
      'Director of Graduate Admissions',
      'Internal Tools Engineer',
      'Senior Software Engineer',
    ])
      expect(readEarlyCareer({ title }).kind, title).toBeNull();
  });

  it('T-854 AC 2: an entry level posting that requires three or more years is labelled', () => {
    const asks = readEarlyCareer({
      title: 'Entry Level Data Analyst',
      text: 'Requirements: 3+ years of professional experience with SQL.',
    });
    expect(asks).toEqual({ kind: 'entry_level', yearsAsked: 3, askedTooMuch: true });
    expect(
      readEarlyCareer({ title: 'Entry Level Data Analyst', text: 'One year of experience helps.' })
        .askedTooMuch,
    ).toBe(false);
    // Not entry level: five years is simply what a senior role asks.
    expect(
      readEarlyCareer({ title: 'Senior Analyst', text: '5 years of experience.' }).askedTooMuch,
    ).toBe(false);
  });

  it('reads the opening of the text when the title says nothing', () => {
    expect(
      readEarlyCareer({
        title: 'Data Analyst',
        text: 'This is an entry level position in our team.',
      }).kind,
    ).toBe('entry_level');
  });
});

describe('yearsAsked', () => {
  it.each([
    ['3+ years of experience', 3],
    ['at least three years of relevant experience', 3],
    ['3-5 years experience in sales', 3],
    ['no years of experience required', 0],
    ['0-2 years of experience', 0],
    ['We have 10 years of experience in this market', null],
    ['Minimum of 5 yrs of hands-on experience', 5],
  ])('%s -> %s', (text, want) => {
    expect(yearsAsked(text)).toBe(want);
  });

  it('is fast on hostile input', () => {
    const t0 = Date.now();
    yearsAsked('9 '.repeat(50_000) + 'years '.repeat(10_000));
    expect(Date.now() - t0).toBeLessThan(500);
  });
});

describe('labelled set (T-854 AC 3)', () => {
  it('T-854 AC 3: the reader reaches 95% precision on 300 labelled postings, and the years are read right', () => {
    expect(LABELLED).toHaveLength(300);
    let tp = 0;
    let predicted = 0;
    let recalled = 0;
    let labelled = 0;
    let yearsRight = 0;
    const wrong: string[] = [];
    for (const p of LABELLED) {
      const r = readEarlyCareer(p);
      if (r.kind !== null) {
        predicted += 1;
        if (r.kind === p.label) tp += 1;
        else wrong.push(`${p.title} -> ${r.kind}`);
      }
      if (p.label !== null) {
        labelled += 1;
        if (r.kind === p.label) recalled += 1;
      }
      if (r.yearsAsked === p.years) yearsRight += 1;
    }
    expect(wrong).toEqual([]);
    expect(tp / predicted).toBeGreaterThanOrEqual(0.95);
    expect(recalled / labelled).toBeGreaterThanOrEqual(0.9);
    expect(yearsRight / LABELLED.length).toBeGreaterThanOrEqual(0.95);
  });
});
