import { describe, expect, it } from 'vitest';
import { htmlToText } from '../html.js';

describe('htmlToText', () => {
  it('decodes escaped HTML, strips tags and keeps block breaks', () => {
    expect(htmlToText('&lt;p&gt;A &amp;amp; B&lt;/p&gt;&lt;p&gt;C&lt;/p&gt;')).toBe('A & B\n\nC');
    expect(htmlToText('<p>x</p><script>alert(1)</script>')).toBe('x\nalert(1)');
  });
  it('treats a lone < as text and survives an unclosed tag', () => {
    expect(htmlToText('1 < 2 and 3 > 2')).toBe('1 < 2 and 3 > 2');
    expect(htmlToText('keep <b unclosed')).toBe('keep');
  });
  it('rejects invalid code points and runs in linear time on hostile input', () => {
    expect(htmlToText('a&#0;b&#xD800;c')).toBe('a b c');
    const started = Date.now();
    htmlToText('<'.repeat(200_000) + 'a'.repeat(200_000));
    htmlToText('&'.repeat(200_000));
    expect(Date.now() - started).toBeLessThan(1500);
  });
  it('caps the output length', () => {
    expect(htmlToText('a'.repeat(500), 100)).toHaveLength(100);
  });
});
