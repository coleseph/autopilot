// T-973: the small RSS reader the job-feed connectors use.
import { describe, expect, it } from 'vitest';
import { RssError, childText, rssItems, type RssNode } from '../rss.js';

const NONE: RssNode = { name: '', text: '', children: [] };

const feed = (items: string) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:tt="https://teamtailor.com/locations"><channel><title>Acme</title>${items}</channel></rss>`;

describe('rssItems', () => {
  it('reads items in order with text, CDATA, entities, nested and empty elements', () => {
    const items = rssItems(
      feed(
        `<item><title>R&amp;D Engineer &#8211; &lt;Go&gt;</title><description><![CDATA[<p>Build & ship</p>]]></description>
         <tt:locations><tt:location><tt:city>Oslo</tt:city><tt:country>Norway</tt:country></tt:location></tt:locations>
         <tt:division/><!-- note --></item><item><title>Second</title></item>`,
      ),
      10,
    );
    expect(items).toHaveLength(2);
    const [first = NONE, second = NONE] = items;
    expect(childText(first, 'title')).toBe('R&D Engineer – <Go>');
    expect(childText(first, 'description')).toBe('<p>Build & ship</p>');
    expect(childText(first, 'tt:division')).toBeUndefined();
    const loc = first.children.find((c) => c.name === 'tt:locations')?.children[0];
    expect(loc?.children.map((c) => [c.name, c.text])).toEqual([
      ['tt:city', 'Oslo'],
      ['tt:country', 'Norway'],
    ]);
    expect(childText(second, 'title')).toBe('Second');
  });

  it('is an empty list for a feed with no items', () => {
    expect(rssItems(feed(''), 10)).toEqual([]);
  });

  it('drops control characters and unknown entities stay as written', () => {
    const [item = NONE] = rssItems(
      feed('<item><title>a&#0;b&#x1F;c &nbsp; &#xD800;</title></item>'),
      1,
    );
    expect(childText(item, 'title')).toBe('abc &nbsp;');
  });

  it.each([
    ['a page that is not a feed', '<html><body>Not found</body></html>'],
    ['a feed cut off inside an item', feed('<item><title>Half').slice(0, -20)],
    ['a feed cut off after its items', feed('<item><title>x</title></item>').replace('</rss>', '')],
    ['an item closed by another element', feed('<item><title>x</link></item>')],
    ['CDATA that never ends', feed('<item><title><![CDATA[x</title></item>')],
    ['a DTD', `<!DOCTYPE rss [<!ENTITY a "b">]>${feed('')}`],
    ['more items than a page may hold', feed('<item/><item/><item/>')],
    ['nesting past the limit', feed(`<item>${'<a>'.repeat(12)}${'</a>'.repeat(12)}</item>`)],
  ])('refuses %s', (_what, xml) => {
    expect(() => rssItems(xml, 2)).toThrow(RssError);
  });
});
