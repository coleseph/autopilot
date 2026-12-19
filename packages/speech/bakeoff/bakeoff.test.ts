import { describe, expect, it } from 'vitest';
import { FakeSpeechToText } from '../src/fake.js';
import { FIXTURES, withFillers } from './fixtures.js';
import {
  countSpokenFillers,
  fillerRecall,
  percentile,
  tokenize,
  wordErrorRate,
} from './metrics.js';
import { THRESHOLDS, formatReport, runBakeoff } from './run.js';

const KEY = '00000000-0000-4000-8000-000000000001';

describe('bake-off metrics', () => {
  it('computes WER ignoring case, punctuation and fillers', () => {
    expect(wordErrorRate('I fixed the slow page.', 'i fixed the slow page')).toBe(0);
    expect(wordErrorRate('I fixed the slow page', 'Um, I fixed the uh slow page')).toBe(0);
    expect(wordErrorRate('one two three four', 'one two three five')).toBe(0.25);
    expect(wordErrorRate('one two', '')).toBe(1);
    expect(wordErrorRate('', '')).toBe(0);
  });

  it('counts fillers and caps recall at 1', () => {
    expect(countSpokenFillers('Um, I think, you know, it was uh fine')).toBe(3);
    expect(fillerRecall(4, 3)).toBe(0.75);
    expect(fillerRecall(2, 5)).toBe(1);
    expect(fillerRecall(0, 0)).toBe(1);
  });

  it('takes nearest-rank percentiles', () => {
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50)).toBe(5);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90)).toBe(9);
    expect(percentile([], 90)).toBe(0);
  });

  it('tokenizes', () => {
    expect(tokenize("Don't stop, now!")).toEqual(["don't", 'stop', 'now']);
  });
});

describe('fixtures', () => {
  it('has 24 fixtures: 8 fluent, 8 with fillers, 8 fast and accented, with unique ids', () => {
    expect(FIXTURES).toHaveLength(24);
    for (const kind of ['fluent', 'fillers', 'fast_accented'])
      expect(FIXTURES.filter((f) => f.kind === kind)).toHaveLength(8);
    expect(new Set(FIXTURES.map((f) => f.id)).size).toBe(24);
  });

  it('scripts real fillers into the filler fixtures, and every answer fits two minutes', () => {
    for (const f of FIXTURES.filter((x) => x.kind === 'fillers')) {
      expect(f.scriptedFillers).toBeGreaterThanOrEqual(3);
      expect(countSpokenFillers(f.script)).toBe(f.scriptedFillers);
    }
    expect(FIXTURES.every((f) => f.approxSeconds <= 120)).toBe(true);
    expect(withFillers('One thing. Two things here today. Three things.').fillers).toBe(3);
  });
});

describe('runBakeoff', () => {
  const target = (transcript: (script: string) => string, runningPolls = 0) => {
    const scripts = new Map<string, string>();
    const adapter = new FakeSpeechToText({
      runningPolls,
      transcript: (job) => {
        const script = scripts.get(job.object.key) ?? '';
        const text = transcript(script);
        return {
          text,
          words: text.split(/\s+/).map((w, i) => ({
            text: w,
            startMs: i * 400,
            endMs: i * 400 + 300,
            confidence: 0.99,
            kind: 'word' as const,
          })),
        };
      },
    });
    let n = 0;
    return {
      adapter,
      audioFor: (f: (typeof FIXTURES)[number]) => {
        const key = `users/${KEY}/audio/${KEY.slice(0, -1)}${(n++ % 10).toString()}`;
        scripts.set(key, f.script);
        return Promise.resolve({ bucket: 'b', key, format: 'mp3' as const });
      },
    };
  };

  it('passes a perfect provider on every threshold', async () => {
    const report = await runBakeoff(target((s) => s));
    expect(report.passed).toBe(true);
    expect(report.werOverall).toBe(0);
    expect(report.fillerRecall).toBe(1);
    expect(formatReport(report)).toContain('meets every threshold');
  });

  it('fails a provider that drops fillers and garbles words', async () => {
    const report = await runBakeoff(
      target((s) =>
        s
          .replace(/\b(um|uh),? /gi, '')
          .replace(/you know /g, '')
          .split(' ')
          .filter((_, i) => i % 4 !== 0)
          .join(' '),
      ),
    );
    expect(report.passed).toBe(false);
    expect(report.checks.fillerRecall).toBe(false);
    expect(report.checks.werOverall).toBe(false);
    expect(formatReport(report)).toContain('Deepgram');
  });

  it('counts a failed job as a miss and fails turnaround', async () => {
    const adapter = new FakeSpeechToText({ transcript: () => 'provider_failed' });
    const report = await runBakeoff({
      adapter,
      fixtures: FIXTURES.slice(0, 3),
      audioFor: () =>
        Promise.resolve({ bucket: 'b', key: `users/${KEY}/audio/${KEY}`, format: 'mp3' }),
    });
    expect(report.passed).toBe(false);
    expect(report.checks.turnaroundP90Seconds).toBe(false);
    expect(report.results.every((r) => r.failed)).toBe(true);
    expect(THRESHOLDS.werFluent).toBe(0.12);
  });
});
