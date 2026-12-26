/**
 * Turns a fetched terms page into the text the watcher hashes (T-953 D5). A real HTML parser (parse5)
 * does the parsing; the caller has already capped the bytes it read. Scripts, styles and other
 * non-content elements are dropped, entities are decoded by the parser, whitespace is collapsed and the
 * text is lower-cased, so a changed nonce, build id or class name raises no task.
 */
import { parse, type DefaultTreeAdapterMap } from 'parse5';

type Node = DefaultTreeAdapterMap['node'];

const SKIPPED = new Set(['script', 'style', 'noscript', 'template', 'svg', 'head']);

/** The text a person would read, from every body text node outside a skipped element. */
export function normaliseTermsHtml(html: string): string {
  const pieces: string[] = [];
  const walk = (node: Node): void => {
    if (node.nodeName === '#text') {
      pieces.push((node as DefaultTreeAdapterMap['textNode']).value);
      return;
    }
    if (SKIPPED.has(node.nodeName)) return;
    if (!('childNodes' in node)) return;
    for (const child of node.childNodes) walk(child);
    // `template` keeps its content apart from childNodes; it is skipped above on purpose.
    pieces.push(' ');
  };
  walk(parse(html));
  return pieces.join(' ').replace(/\s+/gu, ' ').trim().toLowerCase();
}
