import { describe, expect, it } from 'vitest';
import { cutLine, nextQuestion, NOTE_QUESTIONS, validateNote, type ProposedNote } from './note.js';

const WORDS =
  'In spring 2023 I built a weather app with two classmates for my intro class.\nI wrote the forecast page in Python and we came close to winning the class showcase.';

const base = (over: Partial<ProposedNote> = {}): ProposedNote => ({
  title: { text: 'weather app', quote: 'built a weather app' },
  organisation: null,
  start: null,
  end: null,
  facts: [
    {
      text: 'Built a weather app with two classmates.',
      quote: 'I built a weather app with two classmates for my intro class.',
      about: 'did',
      metric: null,
      tools: ['Python'],
    },
  ],
  ...over,
});

describe('T-741 AC 3 (D5): a value without its quote in the words is dropped', () => {
  it('keeps a title and a fact whose quotes are in the words', () => {
    const v = validateNote(base(), WORDS);
    expect(v.title).toBe('weather app');
    expect(v.facts).toHaveLength(1);
    expect(v.facts[0]?.rewritten).toBe(false);
  });

  it('drops a title whose quote is not in the words, or does not carry it', () => {
    expect(
      validateNote(base({ title: { text: 'app', quote: 'a robotics app' } }), WORDS).title,
    ).toBeNull();
    expect(
      validateNote(base({ title: { text: 'chess club', quote: 'built a weather app' } }), WORDS)
        .title,
    ).toBeNull();
  });

  it('never invents an organisation or a date the words do not hold', () => {
    const v = validateNote(
      base({
        organisation: { text: 'Contoso', quote: 'at Contoso' },
        start: { year: 2021, month: 3, quote: 'In spring 2023' },
        end: 'present',
      }),
      WORDS,
    );
    expect(v.organisation).toBeNull();
    expect(v.start).toBeNull();
    expect(v.end).toBeNull();
  });

  it('keeps a date whose year is written in its quote, and present only when the words say so', () => {
    const v = validateNote(
      base({ start: { year: 2023, month: null, quote: 'In spring 2023' } }),
      WORDS,
    );
    expect(v.start).toEqual({ date: '2023-01-01', precision: 'year' });
    const now = validateNote(base({ end: 'present' }), `${WORDS} I still run it today.`);
    expect(now.end).toBe('present');
  });

  it('replaces a sentence that adds a number or scope with the person\u2019s own words', () => {
    const v = validateNote(
      base({
        facts: [
          {
            text: 'Led a team of 12 to win the class showcase.',
            quote: 'we came close to winning the class showcase.',
            about: 'result',
            metric: { value: 12, unit: 'people' },
            tools: ['Rust'],
          },
        ],
      }),
      WORDS,
    );
    expect(v.facts[0]).toMatchObject({
      text: 'we came close to winning the class showcase.',
      rewritten: true,
      metric: null,
      tools: [],
    });
  });

  it('puts back the person\u2019s own words when one changed word turns a near miss into a win', () => {
    const v = validateNote(
      base({
        facts: [
          {
            text: 'Won the class showcase.',
            quote: 'we came close to winning the class showcase',
            about: 'result',
            metric: null,
            tools: [],
          },
        ],
      }),
      WORDS,
    );
    expect(v.facts[0]).toMatchObject({
      text: 'we came close to winning the class showcase',
      rewritten: true,
    });
  });

  it('drops a fact whose quote is not in the words and a repeated fact, and keeps at most eight', () => {
    const f = base().facts[0] as ProposedNote['facts'][number];
    const many = Array.from({ length: 12 }, () => ({ ...f }));
    expect(
      validateNote(base({ facts: [{ ...f, quote: 'not written anywhere' }] }), WORDS).facts,
    ).toEqual([]);
    expect(validateNote(base({ facts: many }), WORDS).facts).toHaveLength(1);
  });

  it('cuts a long line at a sentence end so the provenance validator accepts it', () => {
    const long = `${'A short sentence here. '.repeat(30)}`;
    const cut = cutLine(long);
    expect(cut.length).toBeLessThanOrEqual(400);
    expect(cut.endsWith('.')).toBe(true);
    expect(cutLine('x'.repeat(500), 400)).toHaveLength(400);
    expect(cutLine('word '.repeat(100), 22)).toBe('word word word word');
  });
});

describe('T-741 AC 3 (D6): one question, chosen by code', () => {
  const valid = (about: ('did' | 'result')[]) =>
    validateNote(
      base({
        facts: about.map((a, i) => ({
          text: `Fact ${String(i)}.`,
          quote: i === 0 ? 'I wrote the forecast page in Python' : 'we came close to winning',
          about: a,
          metric: null,
          tools: [],
        })),
      }),
      WORDS,
    );
  it.each([
    [[], 1, 'did'],
    [['result'], 1, 'did'],
    [['did'], 1, 'result'],
    [['did', 'result'], 1, null],
    [[], 2, null],
    [['did'], 2, null],
  ] as const)('facts %j in round %i asks %s', (about, round, want) => {
    expect(nextQuestion(valid([...about]), round)).toBe(want);
  });

  it('the questions are fixed text', () => {
    expect(NOTE_QUESTIONS.did).toBe('What did you do yourself?');
    expect(NOTE_QUESTIONS.result).toBe(
      'What came of it? A number helps, and so does what changed.',
    );
  });
});
