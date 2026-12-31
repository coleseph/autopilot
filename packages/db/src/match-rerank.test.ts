import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = new URL('../../..', import.meta.url).pathname;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) return [];
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx|mjs)$/u.test(name) ? [path] : [];
  });
}

describe('T-979 D1: one writer for the stored rerank answer', () => {
  it('names the three columns only in the schema, the repo module, generated registers and tests', () => {
    const allowed = [
      'packages/db/src/match-rerank.ts',
      'packages/db/src/schema/matching.ts',
      'packages/core/src/privacy/register.generated.ts',
      'packages/llm-gateway/src/register.generated.ts',
      'packages/observability/src/classification.generated.ts',
    ];
    const hits: string[] = [];
    for (const dir of ['apps', 'packages']) {
      for (const file of sources(join(ROOT, dir))) {
        const rel = file.slice(ROOT.length);
        if (/\.(int\.)?test\.tsx?$/u.test(rel) || allowed.includes(rel)) continue;
        if (
          /rerank_(key|tries|tried_at)|\.rerank(Key|Tries|TriedAt)\b/u.test(
            readFileSync(file, 'utf8'),
          )
        )
          hits.push(rel);
      }
    }
    expect(hits).toEqual([]);
  });
});
