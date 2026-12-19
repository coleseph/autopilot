/**
 * Bounded HTML scanning for the board crawler. No DOM and no regex built from page text:
 * `indexOf` loops with hard caps, so hostile pages cannot cost more than a fixed amount of work.
 */
const MAX_SCRIPTS = 50;
const MAX_JSON_BYTES = 1024 * 1024;
const MAX_LINKS = 5000;

/** Parsed bodies of `<script type="application/ld+json">` blocks (invalid JSON is skipped). */
export function jsonLdBlocks(html: string): unknown[] {
  const out: unknown[] = [];
  const lower = html.toLowerCase();
  let from = 0;
  for (let n = 0; n < MAX_SCRIPTS; n += 1) {
    const open = lower.indexOf('<script', from);
    if (open === -1) break;
    const tagEnd = lower.indexOf('>', open);
    if (tagEnd === -1) break;
    const close = lower.indexOf('</script', tagEnd);
    if (close === -1) break;
    from = close + 8;
    if (!lower.slice(open, tagEnd).includes('application/ld+json')) continue;
    const body = html.slice(tagEnd + 1, close);
    if (body.length > MAX_JSON_BYTES) continue;
    try {
      out.push(JSON.parse(body));
    } catch {
      // malformed JSON-LD is common; ignore it
    }
  }
  return out;
}

/** Values of href/src attributes, in document order. */
export function linkTargets(html: string): string[] {
  const out: string[] = [];
  for (const attr of ['href=', 'src=']) {
    let from = 0;
    while (out.length < MAX_LINKS) {
      const at = html.indexOf(attr, from);
      if (at === -1) break;
      from = at + attr.length;
      const quote = html.charAt(from);
      if (quote !== '"' && quote !== "'") continue;
      const end = html.indexOf(quote, from + 1);
      if (end === -1 || end - from > 2100) continue;
      out.push(html.slice(from + 1, end).replaceAll('&amp;', '&'));
    }
  }
  return out;
}

/** All `JobPosting` objects in parsed JSON-LD (handles arrays and `@graph`). */
export function jobPostings(blocks: readonly unknown[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const visit = (node: unknown, depth: number): void => {
    if (depth > 4 || typeof node !== 'object' || node === null) return;
    if (Array.isArray(node)) {
      node.slice(0, 500).forEach((n) => {
        visit(n, depth + 1);
      });
      return;
    }
    const rec = node as Record<string, unknown>;
    const type = rec['@type'];
    if (type === 'JobPosting' || (Array.isArray(type) && type.includes('JobPosting')))
      out.push(rec);
    if (rec['@graph'] !== undefined) visit(rec['@graph'], depth + 1);
  };
  blocks.forEach((b) => {
    visit(b, 0);
  });
  return out;
}
