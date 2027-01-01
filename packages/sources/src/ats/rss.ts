/**
 * The items of an RSS 2.0 feed, read without an XML library (T-973): enough for the job feeds
 * hiring systems publish, and nothing more. No entity is expanded beyond the five XML ones and
 * numeric references, no DTD is read, and nothing in the feed is ever fetched or run.
 *
 * An item is its child elements by name (the namespace prefix kept, `tt:department`), each with its
 * text and its own children, so a nested block such as `tt:locations/tt:location` can be walked.
 */
export interface RssNode {
  readonly name: string;
  /** The element's own text: CDATA and entities decoded, markup of children left out. */
  readonly text: string;
  readonly children: readonly RssNode[];
}

export class RssError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RssError';
  }
}

const NAMED: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-z]{2,4});/gu, (whole, ref: string) => {
    if (ref.startsWith('#')) {
      const code = ref[1] === 'x' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      // Control characters and anything outside Unicode stay out of the text.
      const ok = code === 9 || code === 10 || code === 13 || (code >= 32 && code <= 0x10ffff);
      return ok && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '';
    }
    return Object.hasOwn(NAMED, ref) ? (NAMED[ref] ?? whole) : whole;
  });
}

const NAME = /^[A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?/u;
const MAX_DEPTH = 8;

/** One pass over the text of an element's inside: its text and child elements. */
function readInside(xml: string, start: number, close: string, depth: number) {
  if (depth > MAX_DEPTH) throw new RssError('feed is nested too deeply');
  const children: RssNode[] = [];
  let text = '';
  let i = start;
  for (;;) {
    const lt = xml.indexOf('<', i);
    if (lt === -1) throw new RssError(`feed ends inside <${close}>`);
    text += decode(xml.slice(i, lt));
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt);
      if (end === -1) throw new RssError('feed ends inside CDATA');
      text += xml.slice(lt + 9, end);
      i = end + 3;
    } else if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt);
      if (end === -1) throw new RssError('feed ends inside a comment');
      i = end + 3;
    } else if (xml.startsWith('</', lt)) {
      const gt = xml.indexOf('>', lt);
      if (gt === -1 || xml.slice(lt + 2, gt).trim() !== close)
        throw new RssError(`feed closes <${close}> with another element`);
      return { node: { text: text.trim(), children }, end: gt + 1 };
    } else {
      const child = readElement(xml, lt, depth);
      children.push(child.node);
      i = child.end;
    }
  }
}

function readElement(xml: string, lt: number, depth: number): { node: RssNode; end: number } {
  const name = NAME.exec(xml.slice(lt + 1, lt + 201))?.[0];
  const gt = xml.indexOf('>', lt);
  if (name === undefined || gt === -1) throw new RssError('feed has a broken element');
  if (xml[gt - 1] === '/') return { node: { name, text: '', children: [] }, end: gt + 1 };
  const inside = readInside(xml, gt + 1, name, depth + 1);
  return { node: { name, ...inside.node }, end: inside.end };
}

/**
 * Every `<item>` of the feed, in order. Throws RssError for text that is not an RSS feed, a feed
 * that ends early, or more than `maxItems` items; never returns part of a broken feed.
 */
export function rssItems(xml: string, maxItems: number): RssNode[] {
  if (!/<rss[\s>]/u.test(xml.slice(0, 2000))) throw new RssError('not an RSS feed');
  if (/<!DOCTYPE|<!ENTITY/iu.test(xml)) throw new RssError('feed declares a DTD');
  const items: RssNode[] = [];
  let at = 0;
  for (;;) {
    const m = /<item[\s/>]/u.exec(xml.slice(at));
    if (m === null) break;
    if (items.length >= maxItems) throw new RssError('feed has more items than a page may hold');
    const item = readElement(xml, at + m.index, 0);
    items.push(item.node);
    at = item.end;
  }
  if (!xml.includes('</rss>', at)) throw new RssError('feed does not end');
  return items;
}

/** The text of the first child called `name`; undefined when there is none or it is empty. */
export function childText(node: RssNode, name: string): string | undefined {
  const text = node.children.find((c) => c.name === name)?.text;
  return text === undefined || text === '' ? undefined : text;
}
