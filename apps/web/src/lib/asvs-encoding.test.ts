/**
 * T-510: evidence for ASVS V1.1.2 and V1.2.3 (T-110). Output is encoded by the interpreter that
 * renders it: React escapes every value it renders, and no web, UI or extension source bypasses it
 * by writing raw HTML or building script text. (The admin console's own templating escapes every
 * value; apps/admin/src/admin.unit.test.ts covers it.)
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const DIRS = ['apps/web/src', 'packages/ui/src', 'apps/extension/src'];
const SINKS =
  /dangerouslySetInnerHTML|\.innerHTML\s*=|\.outerHTML\s*=|insertAdjacentHTML|document\.write|new Function\(|\beval\(/u;

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...sources(p));
    else if (/\.(ts|tsx)$/u.test(name) && !name.includes('.test.')) out.push(p);
  }
  return out;
}

describe('T-510 ASVS output encoding evidence', () => {
  it('T-510: test for ASVS V1.1.2 and V1.2.3 no web, UI or extension source writes raw HTML or script text', () => {
    const files = DIRS.flatMap((d) => sources(join(ROOT, d)));
    expect(files.length).toBeGreaterThan(50);
    const offenders = files
      .filter((f) => SINKS.test(readFileSync(f, 'utf8')))
      .map((f) => relative(ROOT, f));
    expect(offenders).toEqual([]);
  });
  it('T-510: test for ASVS V3.7.1 no web, UI or extension source embeds plugin content', () => {
    const files = DIRS.flatMap((d) => sources(join(ROOT, d)));
    const offenders = files
      .filter((f) =>
        /<(object|embed|applet)\b|application\/x-shockwave-flash/u.test(readFileSync(f, 'utf8')),
      )
      .map((f) => relative(ROOT, f));
    expect(offenders).toEqual([]);
  });
});
