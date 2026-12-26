import { describe, expect, it } from 'vitest';
import { normaliseTermsHtml } from './normalise.js';

const page = (body: string, head = '') =>
  `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;

describe('normaliseTermsHtml (T-953 watcher)', () => {
  it('keeps the words a person reads, lower-cased with whitespace collapsed', () => {
    const text = normaliseTermsHtml(
      page('<h1>Terms  of\n Use</h1><p>You   may <b>NOT</b> scrape.</p>'),
    );
    expect(text).toBe('terms of use you may not scrape.');
  });

  it('a changed script nonce, style or build id raises no difference', () => {
    const a = page(
      '<p>Hello</p><script nonce="a1">var v = 1;</script><style>.x{color:red}</style>',
    );
    const b = page(
      '<p>Hello</p><script nonce="zz">var v = 2;</script><style>.y{color:blue}</style>',
      '<meta name="build" content="9">',
    );
    expect(normaliseTermsHtml(a)).toBe(normaliseTermsHtml(b));
    expect(normaliseTermsHtml(a)).toBe('hello');
  });

  it('drops comments, noscript, template and svg, and the title in the head', () => {
    const html = page(
      '<!-- tracking id 5 --><noscript>enable js</noscript><template><p>x</p></template><svg><text>icon</text></svg><p>Real text</p>',
      '<title>Site title</title>',
    );
    expect(normaliseTermsHtml(html)).toBe('real text');
  });

  it('decodes entities and reads nested and malformed markup', () => {
    expect(
      normaliseTermsHtml(page('<p>Fish &amp; chips &nbsp;&lt;ok&gt;<div><span>deep</div>')),
    ).toBe('fish & chips <ok> deep');
    expect(normaliseTermsHtml('<p>no doctype <i>here')).toBe('no doctype here');
  });

  it('a changed word is a different text', () => {
    expect(normaliseTermsHtml(page('<p>You may send</p>'))).not.toBe(
      normaliseTermsHtml(page('<p>You may not send</p>')),
    );
  });

  it('an empty page is the empty string', () => {
    expect(normaliseTermsHtml('')).toBe('');
  });
});
