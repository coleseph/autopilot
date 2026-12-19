import { selectQuestions } from '@autopilot/core';
import { describe, expect, it } from 'vitest';
import { interviewPacksFor, loadInterviewPacks } from '../interview-packs.js';
import { loadPacks } from '../packs.js';

describe('interview packs (T-601 §4.1)', () => {
  const packs = loadInterviewPacks();

  it('loads _common and validates every file', () => {
    expect(packs.find((p) => p.family === '_common')).toBeDefined();
  });

  it('has an interview pack for every T-207 screener family', () => {
    const families = new Set(packs.map((p) => p.family));
    for (const screener of loadPacks())
      expect(families, screener.family).toContain(screener.family);
  });

  it('keeps ids unique across all packs', () => {
    const ids = packs.flatMap((p) => [...p.questions.map((q) => q.id), ...p.asks.map((a) => a.id)]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('gives every stage enough questions to fill a pack', () => {
    for (const p of packs.filter((x) => x.family !== '_common')) {
      const { common, family } = interviewPacksFor(packs, p.family);
      for (const stage of [
        'recruiter_screen',
        'hiring_manager',
        'technical',
        'onsite',
        'unknown',
      ] as const) {
        const out = selectQuestions({ common, family, requirements: [], stage });
        expect(out.questions.length, `${p.family} ${stage}`).toBeGreaterThanOrEqual(2);
        expect(out.asks.length, `${p.family} ${stage}`).toBeGreaterThanOrEqual(2);
      }
    }
  });

  it('falls back to _common for an unknown family', () => {
    const { family } = interviewPacksFor(packs, 'no-such-family');
    expect(family).toBeNull();
  });
});
