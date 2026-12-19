/** T-602 part 1: the pure rubric, fillers, tips and schedule (design sections 5, 6 and 11). */
import { describe, expect, it } from 'vitest';
import { countFillers } from './fillers.js';
import {
  RUBRIC_VERSION,
  WEIGHTS,
  fillerScore,
  lengthScore,
  paceScore,
  scoreKeyMaterial,
  scorePractice,
  speechMetrics,
  type Judgement,
  type SpokenWord,
} from './rubric.js';
import { BOX_INTERVAL_DAYS, afterAnswer, isQuestionKey, nextBox } from './schedule.js';
import { normalizeText, quoteIsVerified } from './text.js';
import { tipsFor } from './tips.js';

const TRANSCRIPT =
  'Last year our checkout service kept timing out during sales. I was asked to fix it. ' +
  'I added a cache and moved the slow query to a background job. ' +
  'As a result, response time dropped by 60 percent and we handled twice the traffic.';

const JUDGEMENT: Judgement = {
  star: {
    situation: { present: true, quote: 'our checkout service kept timing out during sales' },
    task: { present: true, quote: 'I was asked to fix it' },
    action: { present: true, quote: 'I added a cache and moved the slow query' },
    result: { present: true, quote: 'response time dropped by 60 percent' },
  },
  specificity: 'very_specific',
  specificityQuotes: ['moved the slow query to a background job'],
  measurableResult: { present: true, quote: 'dropped by 60 percent' },
  relevance: 'on_topic',
};

const words = (text: string, wpm: number): SpokenWord[] => {
  const per = 60_000 / wpm;
  return text.split(' ').map((w, i) => ({
    text: w,
    startMs: Math.round(i * per),
    endMs: Math.round((i + 1) * per),
    kind: 'word' as const,
  }));
};

describe('quote verification', () => {
  it('matches ignoring case and punctuation, on whole words only', () => {
    expect(quoteIsVerified(TRANSCRIPT, 'Response time dropped, by 60 percent!')).toBe(true);
    expect(quoteIsVerified(TRANSCRIPT, 'response time dropped by 90 percent')).toBe(false);
    expect(quoteIsVerified(TRANSCRIPT, 'heckout servic')).toBe(false);
    expect(quoteIsVerified(TRANSCRIPT, 'a cache')).toBe(false); // too short to count
    expect(normalizeText('It’s  fine.')).toBe("it's fine");
  });
});

describe('fillers', () => {
  it('counts the fixed list and phrases', () => {
    const r = countFillers('Um, so basically you know it was, uh, kind of hard. I mean really.');
    expect(r.counts).toEqual({
      um: 1,
      basically: 1,
      'you know': 1,
      uh: 1,
      'kind of': 1,
      'i mean': 1,
    });
    expect(r.total).toBe(6);
  });

  it('counts like as a filler but not as a verb or comparison', () => {
    expect(countFillers('It was like really hard and, like, slow').counts).toEqual({ like: 2 });
    expect(
      countFillers('I like this team. It looks like a good fit. We would like to grow.').total,
    ).toBe(0);
  });

  it('bands per 100 words', () => {
    expect([fillerScore(1, 100), fillerScore(3, 100), fillerScore(5, 100)]).toEqual([4, 3, 2]);
    expect([fillerScore(8, 100), fillerScore(12, 100), fillerScore(0, 0)]).toEqual([1, 0, 0]);
  });
});

describe('length and pace bands', () => {
  it('scores voice length by speaking seconds and text length by words', () => {
    expect(
      [59_000, 60_000, 150_000, 151_000, 29_000, 181_000].map((ms) => lengthScore('voice', ms, 0)),
    ).toEqual([2, 4, 4, 2, 0, 0]);
    expect([74, 75, 149, 150, 375, 376, 451].map((n) => lengthScore('text', 0, n))).toEqual([
      0, 2, 2, 4, 4, 2, 0,
    ]);
  });
  it('scores pace', () => {
    expect([99, 100, 119, 120, 170, 171, 190, 191].map(paceScore)).toEqual([
      0, 2, 2, 4, 4, 2, 2, 0,
    ]);
  });
});

describe('weights', () => {
  it('sum to 100 in both modes', () => {
    for (const mode of ['voice', 'text'] as const)
      expect(Object.values(WEIGHTS[mode]).reduce((a, b) => a + b, 0)).toBe(100);
  });
});

describe('scorePractice', () => {
  it('scores a verified text answer and is byte-identical on replay (AC 2)', () => {
    const a = scorePractice({ mode: 'text', transcript: TRANSCRIPT, judgement: JUDGEMENT });
    const b = scorePractice({ mode: 'text', transcript: TRANSCRIPT, judgement: JUDGEMENT });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(a.rubricVersion).toBe(RUBRIC_VERSION);
    expect(a.dimensions).toMatchObject({
      star: 4,
      specificity: 4,
      result: 4,
      relevance: 4,
      pace: null,
      fillers: null,
    });
    // Short text: under 75 words scores 0 for length, so the total is the model dimensions only.
    expect(a.dimensions.length).toBe(0);
    expect(a.overall).toBe(80);
  });

  it('scores a voice answer from word timings, with pace and fillers', () => {
    const spoken = words(TRANSCRIPT.repeat(3), 150);
    const s = scorePractice({
      mode: 'voice',
      transcript: TRANSCRIPT,
      words: spoken,
      judgement: JUDGEMENT,
    });
    expect(s.metrics?.wpm).toBe(150);
    expect(s.dimensions.pace).toBe(4);
    expect(s.dimensions.fillers).toBe(4);
    expect(s.overall).toBeGreaterThan(0);
  });

  it('scores a voice answer from precomputed metrics exactly as from word timings', () => {
    const spoken = words(TRANSCRIPT.repeat(3), 150);
    const fromWords = scorePractice({
      mode: 'voice',
      transcript: TRANSCRIPT,
      words: spoken,
      judgement: JUDGEMENT,
    });
    const fromMetrics = scorePractice({
      mode: 'voice',
      transcript: TRANSCRIPT,
      ...(fromWords.metrics ? { metrics: fromWords.metrics } : {}),
      judgement: JUDGEMENT,
    });
    expect(fromMetrics).toEqual(fromWords);
  });

  it('earns nothing for a quote the transcript does not contain', () => {
    const invented: Judgement = {
      ...JUDGEMENT,
      star: {
        ...JUDGEMENT.star,
        result: { present: true, quote: 'revenue grew by 400 percent that quarter' },
      },
      specificity: 'very_specific',
      specificityQuotes: [
        'rebuilt the entire platform alone',
        'moved the slow query to a background job',
      ],
      measurableResult: { present: true, quote: 'revenue grew by 400 percent that quarter' },
    };
    const s = scorePractice({ mode: 'text', transcript: TRANSCRIPT, judgement: invented });
    expect(s.dimensions.star).toBe(3);
    expect(s.dimensions.specificity).toBe(3); // one unverifiable quote: one step down
    expect(s.dimensions.result).toBe(0);
    expect(s.verified.map((v) => v.quote)).not.toContain(
      'revenue grew by 400 percent that quarter',
    );
  });

  it('a measurable result needs a digit or an outcome word in its quote', () => {
    const j: Judgement = {
      ...JUDGEMENT,
      measurableResult: { present: true, quote: 'we handled twice the traffic' },
    };
    expect(
      scorePractice({ mode: 'text', transcript: TRANSCRIPT, judgement: j }).dimensions.result,
    ).toBe(0);
    const k: Judgement = {
      ...JUDGEMENT,
      measurableResult: { present: true, quote: 'dropped by 60 percent' },
    };
    expect(
      scorePractice({ mode: 'text', transcript: TRANSCRIPT, judgement: k }).dimensions.result,
    ).toBe(4);
  });

  it('without a judgement the model dimensions are not scored and the code dimensions stand', () => {
    const s = scorePractice({ mode: 'text', transcript: TRANSCRIPT, judgement: null });
    expect(s.modelScored).toBe(false);
    expect(s.dimensions).toMatchObject({
      star: null,
      specificity: null,
      result: null,
      relevance: null,
    });
    expect(s.dimensions.length).not.toBeNull();
    expect(s.overall).toBe(0);
  });

  it('measures speaking time from the first word start to the last word end', () => {
    const m = speechMetrics([
      { text: 'hello', startMs: 500, endMs: 900, kind: 'word' },
      { text: ',', startMs: 900, endMs: 900, kind: 'punct' },
      { text: 'world', startMs: 1000, endMs: 1500, kind: 'word' },
    ]);
    expect([m.speakingMs, m.words]).toEqual([1000, 2]);
  });
});

describe('tips', () => {
  it('shows at most three, weakest first, from the fixed library only', () => {
    const s = scorePractice({ mode: 'text', transcript: TRANSCRIPT, judgement: null });
    const tips = tipsFor(s);
    expect(tips.length).toBeLessThanOrEqual(3);
    expect(tips[0]?.dimension).toBe('length');
    const weak = scorePractice({
      mode: 'text',
      transcript: TRANSCRIPT,
      judgement: {
        ...JUDGEMENT,
        specificity: 'vague',
        specificityQuotes: [],
        measurableResult: { present: false, quote: '' },
        relevance: 'off_topic',
        star: {
          situation: { present: false, quote: '' },
          task: { present: false, quote: '' },
          action: { present: false, quote: '' },
          result: { present: false, quote: '' },
        },
      },
    });
    expect(tipsFor(weak).map((t) => t.dimension)).toEqual(['star', 'result', 'relevance']);
  });
});

describe('spaced repetition', () => {
  it('moves the box by score', () => {
    expect([
      nextBox(3, 59),
      nextBox(3, 60),
      nextBox(3, 79),
      nextBox(3, 80),
      nextBox(5, 95),
    ]).toEqual([1, 3, 3, 4, 5]);
  });
  it('starts new questions in box 1 and sets the due date from the interval', () => {
    const now = new Date('2026-12-19T12:00:00Z');
    const first = afterAnswer(null, 85, now);
    expect(first.box).toBe(2);
    expect(first.dueAt.toISOString()).toBe('2026-12-21T12:00:00.000Z');
    expect(BOX_INTERVAL_DAYS[5]).toBe(14);
  });
  it('accepts only the three question key shapes', () => {
    expect(['pack:abc-123', 'req:9f', 'common:q_1'].every(isQuestionKey)).toBe(true);
    expect(['', 'pack:', 'x:1', 'pack:a b', 'pack:../x'].some(isQuestionKey)).toBe(false);
  });
});

describe('score key', () => {
  it('is the same for the same question and transcript after normalisation, and differs otherwise', () => {
    const a = scoreKeyMaterial('pack:1', 'Hello,  World!');
    expect(scoreKeyMaterial('pack:1', 'hello world')).toBe(a);
    expect(scoreKeyMaterial('pack:2', 'hello world')).not.toBe(a);
    expect(scoreKeyMaterial('pack:1', 'hello there')).not.toBe(a);
  });
});
