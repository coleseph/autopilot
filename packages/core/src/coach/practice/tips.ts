/**
 * Feedback comes from this fixed library, never from model prose, so a transcript cannot put text
 * into what the user reads (T-602 design §5). At most three tips, weakest dimension first.
 */
import type { Dimension, DimensionScores, PracticeScore } from './rubric.js';

type TipTable = Readonly<Record<Dimension, Readonly<Record<number, string>>>>;

export const TIPS: TipTable = {
  star: {
    0: 'Tell it as a story: the situation, your task, what you did, and how it ended.',
    1: 'Add the missing parts of the story. Interviewers listen for situation, task, action and result.',
    2: 'You covered half of the story. Name the situation and the result so the answer is complete.',
    3: 'Nearly complete. Add the one part that is missing, often the result.',
  },
  specificity: {
    1: 'Replace general statements with one concrete example: what you built, for whom, with what.',
    2: 'Add detail about what you personally did, such as the tool, the scale or the decision.',
    3: 'Good detail. One more specific, such as a number or a name of the system, makes it stand out.',
  },
  result: {
    0: 'End with a measurable result: a number, a percentage, a time saved or a count.',
  },
  relevance: {
    0: 'Answer the question that was asked first, then add context.',
    2: 'Tie your example more directly to what the question asks about.',
  },
  length: {
    0: 'Aim for one to two and a half minutes. Much shorter or longer loses the listener.',
    2: 'Close to the target length. Aim for one to two and a half minutes.',
  },
  pace: {
    0: 'Aim for about 120 to 170 words a minute. Slow down or speed up a little.',
    2: 'Your pace is close. Aim for about 120 to 170 words a minute.',
  },
  fillers: {
    0: 'Pause instead of saying um, uh or like. A short silence sounds confident.',
    1: 'Many filler words. Try pausing for a breath where you would say um or like.',
    2: 'Some filler words. A short pause works better.',
    3: 'A few filler words. Almost there.',
  },
};

export interface Tip {
  readonly dimension: Dimension;
  readonly text: string;
}

const ORDER: readonly Dimension[] = [
  'star',
  'result',
  'specificity',
  'relevance',
  'length',
  'pace',
  'fillers',
];

/** Up to three tips for the lowest scored dimensions; ties go in the fixed order above. */
export function tipsFor(score: Pick<PracticeScore, 'dimensions'>): Tip[] {
  const d: DimensionScores = score.dimensions;
  return ORDER.flatMap((dimension, i) => {
    const s = d[dimension];
    const text = s === null ? undefined : TIPS[dimension][s];
    return text === undefined ? [] : [{ dimension, text, s: s ?? 4, i }];
  })
    .sort((a, b) => a.s - b.s || a.i - b.i)
    .slice(0, 3)
    .map(({ dimension, text }) => ({ dimension, text }));
}
