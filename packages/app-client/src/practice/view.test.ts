import { describe, expect, it } from 'vitest';
import { highlight, voiceMinutesLeft, wordCount } from './view.js';

describe('highlight', () => {
  const t = 'I led the migration. We cut errors by 40% in a month. Then I wrote it up.';

  it('marks only quotes the transcript contains and joins back to the transcript', () => {
    const spans = highlight(t, ['cut errors by 40%', 'not in the transcript']);
    expect(spans.map((s) => s.text).join('')).toBe(t);
    expect(spans.filter((s) => s.quoted).map((s) => s.text)).toEqual(['cut errors by 40%']);
  });

  it('merges overlapping and touching quotes, in order', () => {
    const spans = highlight(t, ['We cut errors by 40% in', 'errors by 40% in a month', 'I led']);
    expect(spans.map((s) => s.text).join('')).toBe(t);
    expect(spans.filter((s) => s.quoted).map((s) => s.text)).toEqual([
      'I led',
      'We cut errors by 40% in a month',
    ]);
  });

  it('never adds text and tolerates empty input', () => {
    expect(highlight('', ['x'])).toEqual([]);
    expect(highlight('abc', ['', '  '])).toEqual([{ text: 'abc', quoted: false }]);
  });
});

describe('wordCount', () => {
  it('counts words across any whitespace', () => {
    expect(wordCount('  one two\nthree\t four ')).toBe(4);
    expect(wordCount('')).toBe(0);
  });
});

describe('voiceMinutesLeft', () => {
  it('rounds down to whole minutes', () => {
    expect(voiceMinutesLeft(600)).toContain('about 10 minutes');
    expect(voiceMinutesLeft(119)).toContain('about 1 minute of');
    expect(voiceMinutesLeft(59)).toContain('less than a minute of');
  });
});
