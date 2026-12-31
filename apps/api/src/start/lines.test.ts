import { EMPTY_START_STATE } from '@autopilot/core';
import type { StartCounts, StartState } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { explain, type ExplainArgs } from './lines';

const TITLE = '11111111-1111-4111-8111-111111111111';

const withFacts: StartState = {
  ...EMPTY_START_STATE,
  facts: {
    titles: { value: [TITLE], origin: 'said', confirmed: true },
    where: {
      value: { modes: ['remote'], places: [], states: [] },
      origin: 'said',
      confirmed: true,
    },
  },
};

const counts = (over: Partial<StartCounts>): StartCounts => ({
  fits: 412,
  depends: 236,
  undecided: { level: 171, needsSponsorship: 65 },
  fitsStatingPay: 300,
  widenings: [],
  ...over,
});

const base = (over: Partial<ExplainArgs>): ExplainArgs => ({
  state: withFacts,
  counts: counts({}),
  count: 'ok',
  jobsRefusedByLimit: false,
  previous: null,
  leftOut: null,
  rulesOnlyNote: false,
  choice: null,
  choiceName: null,
  lexicon: null,
  ...over,
});

describe('T-865: the words of an answer and the next question', () => {
  it('says the two numbers and asks the two questions that settle the most', () => {
    const out = explain(base({}));
    expect(out.lines.map((l) => l.id)).toEqual(['count', 'depends_all']);
    expect(out.lines[0]?.text).toBe('412 jobs fit that.');
    expect(out.next?.is).toBe('ask');
    if (out.next?.is !== 'ask') throw new Error('expected a question');
    expect(out.next.questions.map((q) => q.fact)).toEqual(['level', 'needsSponsorship']);
    expect(out.asked).toEqual(['level', 'needsSponsorship']);
    expect(out.next.questions[0]?.answers.length).toBeGreaterThan(0);
  });

  it('says up or down from the number the page showed', () => {
    const out = explain(
      base({
        previous: 533,
        counts: counts({ fits: 598, depends: 0, undecided: {}, fitsStatingPay: 0 }),
      }),
    );
    expect(out.lines[0]?.text).toBe('598 fit you now, up from 533.');
    expect(out.next).toBeNull();
  });

  it('asks for the title first and the place second, with no count', () => {
    const noWhere: StartState = { ...withFacts, facts: { titles: withFacts.facts.titles } };
    expect(
      explain(base({ state: EMPTY_START_STATE, counts: null, count: 'not_counted' })).lines[0]?.id,
    ).toBe('ask_titles');
    expect(explain(base({ state: noWhere, counts: null, count: 'not_counted' })).lines[0]?.id).toBe(
      'ask_where',
    );
  });

  it('keeps the last number and offers sign-up when the count is refused', () => {
    const out = explain(base({ counts: null, count: 'refused' }));
    expect(out.lines.map((l) => l.id)).toEqual(['limit_counts']);
  });

  it('says what was left out of a message, and that no AI read it', () => {
    const out = explain(base({ leftOut: 'cut', rulesOnlyNote: true }));
    expect(out.lines.slice(0, 2).map((l) => l.id)).toEqual(['left_out', 'rules_only']);
  });

  it('offers a widening that needs no place name, with the real number', () => {
    const onsite: StartState = {
      ...withFacts,
      facts: {
        ...withFacts.facts,
        where: {
          value: { modes: ['onsite'], places: [], states: [] },
          origin: 'said',
          confirmed: true,
        },
      },
    };
    const out = explain(
      base({
        state: onsite,
        counts: counts({
          fits: 5,
          depends: 0,
          undecided: {},
          widenings: [{ offer: { kind: 'add_remote' }, adds: 80 }],
        }),
      }),
    );
    expect(out.next?.is).toBe('widen');
    if (out.next?.is === 'widen') {
      expect(out.next.line.text).toBe('Remote jobs would add 80.');
      expect(out.next.set).toEqual({
        where: { modes: ['onsite', 'remote'], places: [], states: [] },
      });
    }
  });
});
