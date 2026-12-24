/**
 * T-805 (docs/design/T-805.md section 6): no row that a later reader joins on may get a made-up or
 * missing trace id. Production code takes the id from the origin in scope (`currentOrigin()`), which
 * throws without one; these patterns were the old ways around that, so they are banned outright.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));

/** The client-side ids of the extension and the logger's optional field are not database writes. */
const ALLOWED = new Set([
  'packages/observability/src/logger.ts',
  'packages/observability/src/tracing.ts',
  'packages/observability/src/origin.ts',
  'packages/contracts/src/trace-testing.ts',
]);
const SKIPPED_TOPS = new Set(['apps/extension', 'apps/web', 'apps/mobile', 'packages/app-client']);

const PATTERNS: readonly { name: string; re: RegExp }[] = [
  { name: 'currentTraceId() ?? fallback', re: /currentTraceId\(\)\s*\?\?/u },
  {
    name: 'a random id as a trace id',
    re: /\btrace[Ii]d\b[^\n;]*\b(randomUUID|uuidv7|randomBytes)\(/u,
  },
  {
    name: 'a wf: or other invented trace id',
    re: /\btrace[Ii]d\b[^\n;]*[`'"](wf|auth|auto|outbox|notify|scheduler|ops-[a-z]+):/u,
  },
  { name: 'a null trace id', re: /\btraceId:\s*null\b/u },
];

/** The 1-based lines of `text` that match a banned pattern, with the pattern's name. */
export function nullTraceSites(text: string): { line: number; name: string }[] {
  const out: { line: number; name: string }[] = [];
  text.split('\n').forEach((l, i) => {
    for (const p of PATTERNS) if (p.re.test(l)) out.push({ line: i + 1, name: p.name });
  });
  return out;
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules' || name === 'dist' || name === '.next') return [];
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const isTest = (rel: string): boolean =>
  /\.(test|test-d|int\.test|e2e\.test)\.tsx?$/u.test(rel) ||
  /\/(__tests__|test|fixtures)\//u.test(rel) ||
  /\/test-support\.ts$/u.test(rel);

describe('T-805: no invented or missing trace ids', () => {
  it('finds each banned pattern in planted code', () => {
    const bad = [
      'const t = currentTraceId() ?? randomUUID();',
      'traceId: randomUUID(),',
      'const traceId = `stripe:${randomUUID()}`;',
      "traceId: `wf:${DBOS.workflowID ?? 'none'}`,",
      'traceId: currentTraceId() ?? null,',
      'await audit({ traceId: null });',
    ];
    for (const b of bad) expect(nullTraceSites(b), b).not.toEqual([]);
    for (const ok of [
      'const t = currentOrigin();',
      'traceId: currentOrigin().traceId,',
      'traceId: currentTraceId() ?? undefined, // log line only',
    ])
      expect(
        nullTraceSites(ok).map((s) => s.name),
        ok,
      ).not.toContain('a null trace id');
  });

  it('production code takes every trace id from the origin in scope', () => {
    const bad: string[] = [];
    for (const top of ['apps', 'packages']) {
      for (const f of walk(join(root, top))) {
        const rel = relative(root, f);
        if (!/\/src\/.*\.tsx?$/u.test(rel) || isTest(rel) || ALLOWED.has(rel)) continue;
        if ([...SKIPPED_TOPS].some((s) => rel.startsWith(`${s}/`))) continue;
        for (const s of nullTraceSites(readFileSync(f, 'utf8')))
          bad.push(`${rel}:${String(s.line)} ${s.name}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
