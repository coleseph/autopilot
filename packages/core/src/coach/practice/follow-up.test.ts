import { describe, expect, it } from 'vitest';
import {
  followUpText,
  MAX_USES_PER_KIND,
  nextFollowUp,
  readableAnswer,
  type FollowUpKind,
} from './follow-up.js';
import type { Judgement } from './rubric.js';

const none = { present: false, quote: '' };
const q = (quote: string) => ({ present: true, quote });
const judge = (over: Partial<Judgement> = {}): Judgement => ({
  star: { situation: none, task: none, action: none, result: none },
  specificity: 'specific',
  specificityQuotes: [],
  measurableResult: none,
  relevance: 'on_topic',
  ...over,
});
const ANSWER =
  'I rebuilt the release pipeline for our team, and deploys got faster. It was the hardest project I had.';
const ACTION = 'I rebuilt the release pipeline for our team';
const RESULT = 'deploys got faster';
const next = (
  j: Judgement | null,
  used: FollowUpKind[] = [],
  kind: 'behavioral' | 'role' | 'motivation' = 'behavioral',
) => nextFollowUp({ judgement: j, answer: ANSWER, questionKind: kind, used });

describe('the follow-up of a full practice interview (T-848 D3)', () => {
  it('asks about the result when there is an action and no result, quoting the person', () => {
    const r = next(judge({ star: { ...judge().star, action: q(ACTION) } }));
    expect(r).toEqual({ step: 'follow_up', kind: 'result', quote: ACTION });
    expect(followUpText('result', ACTION)).toBe(`You said: "${ACTION}". What came of it?`);
    expect(followUpText('result', ACTION, true)).toContain('How did it end?');
  });

  it('asks for the own part when there is a result and no action, and for a measure otherwise', () => {
    const star = { ...judge().star, result: q(RESULT) };
    expect(next(judge({ star }))).toMatchObject({ kind: 'own_part', quote: RESULT });
    const both = { ...star, action: q(ACTION) };
    expect(next(judge({ star: both }))).toMatchObject({ kind: 'measure' });
    expect(next(judge({ star: both, measurableResult: q(RESULT) }))).toMatchObject({
      kind: 'again',
    });
  });

  it('asks for an example when the answer stays general, before a measure', () => {
    const star = { ...judge().star, action: q(ACTION), result: q(RESULT) };
    expect(next(judge({ star, specificity: 'vague', specificityQuotes: [ACTION] }))).toMatchObject({
      kind: 'example',
    });
  });

  it('asks the main question again when the answer is off topic, and moves on when nothing can be judged', () => {
    expect(next(judge({ relevance: 'off_topic' }))).toEqual({ step: 'back' });
    expect(next(null)).toEqual({ step: 'next' });
    expect(next(judge())).toEqual({ step: 'next' }); // nothing in the answer to quote
  });

  it('T-848 AC 2: uses a kind at most twice, never twice in a row, and again gives way to hardest', () => {
    const full = judge({
      star: { ...judge().star, action: q(ACTION), result: q(RESULT) },
      measurableResult: q(RESULT),
    });
    expect(next(full, [])).toMatchObject({ kind: 'again' });
    expect(next(full, ['again'])).toMatchObject({ kind: 'hardest' });
    expect(next(full, ['again', 'hardest'])).toEqual({ step: 'next' });
    expect(MAX_USES_PER_KIND).toBe(2);
    const open = judge({ star: { ...judge().star, action: q(ACTION) } });
    expect(next(open, ['result'])).toMatchObject({ kind: 'again' });
    expect(next(open, ['result', 'again', 'result'])).toMatchObject({ kind: 'hardest' });
  });

  it('only asks about story parts for a behavioral question, and about the reason for a motivation one', () => {
    const open = judge({ star: { ...judge().star, action: q(ACTION) } });
    expect(next(open, [], 'role')).toMatchObject({ kind: 'again' });
    const general = judge({ specificity: 'vague', specificityQuotes: [ACTION] });
    expect(next(general, [], 'motivation')).toMatchObject({ kind: 'reason', quote: ACTION });
  });

  it('never quotes words that are not in the answer, that are too short or too long, or that fail the screen', () => {
    const star = (quote: string) => ({ ...judge().star, action: q(quote) });
    expect(next(judge({ star: star('I invented this sentence entirely') }))).toEqual({
      step: 'next',
    });
    expect(next(judge({ star: star('I did it') }))).toEqual({ step: 'next' });
    const long =
      'I rebuilt the release pipeline for our team, and deploys got faster for everyone who shipped code to customers every week';
    expect(
      nextFollowUp({
        judgement: judge({ star: star(long) }),
        answer: `${long}.`,
        questionKind: 'behavioral',
        used: [],
      }),
    ).toMatchObject({ quote: ACTION });
    const veteran = nextFollowUp({
      judgement: judge({ star: star('As a veteran I ran the release pipeline') }),
      answer: 'As a veteran I ran the release pipeline for the team.',
      questionKind: 'behavioral',
      used: [],
    });
    expect(veteran).toEqual({ step: 'next' });
  });
});

describe('what the model may read (T-848 D9)', () => {
  it('keeps the sentences that pass the screen and drops the others without a trace', () => {
    const r = readableAnswer('I ran the team. As a veteran I led a unit. We shipped on time.');
    expect(r.text).toBe('I ran the team. We shipped on time.');
    expect(r.whole).toBe(false);
    expect(r.text).not.toContain('veteran');
  });

  it('is whole when every sentence passes, and empty for an empty answer', () => {
    expect(readableAnswer('I ran the team. We shipped.')).toEqual({
      text: 'I ran the team. We shipped.',
      whole: true,
    });
    expect(readableAnswer('')).toEqual({ text: '', whole: true });
  });
});
