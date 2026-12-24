/** T-802 A9: one module decides who the visitor is. Nothing else under apps/api/src may read the raw address. */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(__dirname, '..', 'src');
const ALLOWED = new Set(['routing/client.ts']);
const FORBIDDEN = [
  /\b(?:req|request)\.ip\b/u,
  /x-forwarded-for/iu,
  /\bsocket\.remoteAddress\b/u,
  /\braw\.headers\b/u,
];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory()
      ? files(p)
      : p.endsWith('.ts') && !p.endsWith('.test.ts')
        ? [p]
        : [];
  });
}

describe('client address guard', () => {
  it('only routing/client.ts reads req.ip, the socket address or x-forwarded-for', () => {
    const hits = files(SRC)
      .filter((p) => !ALLOWED.has(relative(SRC, p)))
      .filter((p) => FORBIDDEN.some((re) => re.test(readFileSync(p, 'utf8'))))
      .map((p) => relative(SRC, p));
    expect(hits).toEqual([]);
  });
});
