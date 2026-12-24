/**
 * T-805 (docs/design/T-805.md section 3): a `TraceOrigin` is made only by packages/observability/src/origin.ts,
 * from inside a live span. Any other object literal of that shape could carry an invented trace id.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
// The factory, the file that declares the type, and the test-only factory (checked below).
const ALLOWED = new Set([
  'packages/observability/src/origin.ts',
  'packages/contracts/src/trace.ts',
  'packages/contracts/src/trace-testing.ts',
]);

/** Files that are tests or test support: they alone may import the test-only origin factory. */
const isTestFile = (rel: string): boolean =>
  /\.(test|test-d)\.tsx?$/u.test(rel) ||
  /\/__tests__\//u.test(rel) ||
  /\/test\//u.test(rel) ||
  rel === 'packages/observability/src/test-support.ts';

/** `kind: 'request' | 'workflow' | 'system'` next to `traceId` in one object literal. */
export function originLiterals(text: string): number[] {
  const out: number[] = [];
  const re = /kind:\s*'(request|workflow|system)'/gu;
  for (const m of text.matchAll(re)) {
    const at = m.index;
    const open = text.lastIndexOf('{', at);
    const close = text.indexOf('}', at);
    if (open < 0 || close < 0) continue;
    if (/\btraceId\b/u.test(text.slice(open, close + 1)))
      out.push(text.slice(0, at).split('\n').length);
  }
  return out;
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules' || name === 'dist' || name === '.next') return [];
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

describe('TraceOrigin literals', () => {
  it('finds the shape in planted code', () => {
    expect(
      originLiterals("const o = { kind: 'system', traceId: 'a'.repeat(32), job: 'x' };"),
    ).toEqual([1]);
    expect(originLiterals("x({\n  traceId,\n  kind: 'workflow',\n});")).toEqual([3]);
    expect(originLiterals("const e = { kind: 'request' };")).toEqual([]);
  });

  it('is built nowhere outside origin.ts', () => {
    const bad: string[] = [];
    for (const top of ['apps', 'packages']) {
      for (const f of walk(join(root, top))) {
        const rel = relative(root, f);
        if (!/\/src\/.*\.tsx?$/u.test(rel) || /\.test\.tsx?$/u.test(rel) || ALLOWED.has(rel))
          continue;
        for (const line of originLiterals(readFileSync(f, 'utf8')))
          bad.push(`${rel}:${String(line)}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('keeps the test-only origin factory out of production code', () => {
    const bad: string[] = [];
    for (const top of ['apps', 'packages']) {
      for (const f of walk(join(root, top))) {
        const rel = relative(root, f);
        if (
          !/\.tsx?$/u.test(rel) ||
          isTestFile(rel) ||
          rel === 'packages/contracts/src/trace-testing.ts'
        )
          continue;
        if (
          /testTraceOrigin|@autopilot\/contracts\/testing|trace-testing/u.test(
            readFileSync(f, 'utf8'),
          )
        )
          bad.push(rel);
      }
    }
    expect(bad).toEqual([]);
  });
});
