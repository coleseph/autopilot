/** T-725 AC 2: the incoming request's cookies are turned into API call settings in one module. */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('..', import.meta.url));

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...sources(p));
    else if (/\.(ts|tsx)$/.test(name) && !name.includes('.test.')) out.push(p);
  }
  return out;
}

describe('server API settings (T-725)', () => {
  it('T-725: only server-api.ts reads the cookie jar to build a Cookie header', () => {
    const readers = sources(SRC)
      .filter((f) => /\.getAll\(\)/.test(readFileSync(f, 'utf8')))
      .map((f) => relative(SRC, f).split('\\').join('/'));
    expect(readers).toEqual(['lib/server-api.ts']);
  });

  it('T-725: no page, action or source rebuilds the cookie header by hand', () => {
    const offenders = sources(SRC)
      .filter((f) => !f.endsWith('server-api.ts'))
      .filter((f) => /cookieHeader:\s*jar\b/.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
