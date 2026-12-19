import { describe, expect, it } from 'vitest';
import {
  buildVoiceContext,
  cleanUserPhrases,
  extractStyleFeatures,
  findBannedPhrases,
  GLOBAL_BANNED_PHRASES,
  MAX_PHRASE_LENGTH,
  MAX_USER_BANNED_PHRASES,
  mergeBannedPhrases,
} from './index.js';

const casualOne =
  "I'm a developer who loves small tools. I don't like long meetings! We shipped it in a week, and it's still running. " +
  "Honestly, I'd rather write code than slides. What did I learn? Ship early. I've done this for years and I'll keep doing it. " +
  "My team likes it. It's simple, it's fast, and it doesn't break. I can't stop tinkering with it, and that's fine. " +
  "We didn't plan it that way, but it's how things went. I'm happy with it.";
const casual = [casualOne, casualOne, casualOne].join(' ');
const formal =
  'The organization has historically prioritized the systematic evaluation of infrastructure reliability across distributed environments. ' +
  'Consequently, the engineering department implemented a comprehensive framework for monitoring service performance and identifying emerging risks. ' +
  'Subsequent analysis demonstrated measurable improvements in availability, while operational expenditure decreased substantially over the following fiscal year. ' +
  'These outcomes were documented thoroughly and communicated to all relevant stakeholders throughout the enterprise during quarterly reviews.';

describe('extractStyleFeatures', () => {
  it('reads a casual writer as casual with contractions and first person', () => {
    const f = extractStyleFeatures([casual]);
    expect(f.formality).toBe('casual');
    expect(f.contractionsPer100).toBeGreaterThan(3);
    expect(f.firstPersonPer100).toBeGreaterThan(4);
    expect(f.reliable).toBe(true);
  });

  it('reads a formal writer as formal with long words and no contractions', () => {
    const f = extractStyleFeatures([formal]);
    expect(f.formality).toBe('formal');
    expect(f.avgWordLength).toBeGreaterThan(6.5);
    expect(f.contractionsPer100).toBe(0);
  });

  it('is deterministic, counts samples and never echoes the text', () => {
    const a = extractStyleFeatures([casual, formal]);
    expect(extractStyleFeatures([casual, formal])).toEqual(a);
    expect(a.sampleCount).toBe(2);
    expect(JSON.stringify(a)).not.toContain('developer');
  });

  it('marks short input unreliable and handles empty input', () => {
    expect(extractStyleFeatures(['Short note.']).reliable).toBe(false);
    const e = extractStyleFeatures([]);
    expect(e.wordCount).toBe(0);
    expect(e.avgSentenceWords).toBe(0);
  });

  it('detects bullets, questions and em dashes', () => {
    const f = extractStyleFeatures(['- one\n- two\nWhat now? Fine — go.']);
    expect(f.bulletLineShare).toBeGreaterThan(0.5);
    expect(f.questionsPer100Sentences).toBeGreaterThan(0);
    expect(f.usesEmDash).toBe(true);
  });
});

describe('banned phrases', () => {
  it('merges the global list with the user list without duplicates', () => {
    const merged = mergeBannedPhrases(['Synergy', 'my own phrase']);
    expect(merged).toContain('my own phrase');
    expect(merged.filter((p) => p === 'synergy')).toHaveLength(1);
    expect(merged.length).toBe(GLOBAL_BANNED_PHRASES.length + 1);
  });

  it('cleans user phrases: trim, lowercase, dedupe, drop empty', () => {
    expect(cleanUserPhrases(['  Hello   World ', 'hello world', '', '  '])).toEqual([
      'hello world',
    ]);
  });

  it('enforces limits', () => {
    expect(() => cleanUserPhrases(['x'.repeat(MAX_PHRASE_LENGTH + 1)])).toThrow(RangeError);
    const many = Array.from({ length: MAX_USER_BANNED_PHRASES + 1 }, (_, i) => `phrase ${i}`);
    expect(() => cleanUserPhrases(many)).toThrow(RangeError);
  });

  it('finds whole-phrase matches case-insensitively and not inside other words', () => {
    const phrases = mergeBannedPhrases(['circle back']);
    expect(findBannedPhrases('We will Circle  Back soon, with great SYNERGY.', phrases)).toEqual(
      expect.arrayContaining(['circle back', 'synergy']),
    );
    expect(findBannedPhrases('Synergistic effects and delved deeply', phrases)).toEqual([]);
  });

  it('treats regex characters in phrases literally', () => {
    expect(findBannedPhrases('use c++ (fast)', ['c++', '(fast)'])).toEqual(['c++', '(fast)']);
  });
});

describe('buildVoiceContext', () => {
  it('gives hints for a reliable profile and none otherwise', () => {
    const ctx = buildVoiceContext(extractStyleFeatures([casual]), ['circle back']);
    expect(ctx.styleHints.join(' ')).toMatch(/conversational/);
    expect(ctx.styleHints.join(' ')).toMatch(/contractions naturally/);
    expect(ctx.bannedPhrases).toContain('circle back');
    expect(buildVoiceContext(null, []).styleHints).toEqual([]);
    expect(buildVoiceContext(extractStyleFeatures(['short']), []).styleHints).toEqual([]);
  });

  it('never contains the sample text', () => {
    const ctx = buildVoiceContext(extractStyleFeatures([casual]), []);
    expect(JSON.stringify(ctx.styleHints)).not.toContain('tinkering');
  });
});
