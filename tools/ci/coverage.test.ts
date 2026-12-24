// T-808 self-tests: the ratchet, the carrier rule and the changed-lines rule on fixtures.
import { describe, expect, it } from 'vitest';
import {
  type Floors,
  type GitReader,
  type Merged,
  baseChecks,
  changedLines,
  checkCarriers,
  checkChanged,
  checkFloors,
  checkRatchet,
  mergeCoverage,
  packageOf,
  parseAddedLines,
  parseCoverage,
} from './coverage.js';

const ROOT = '/repo';

/** An istanbul-shaped file: one statement per line, one branch with two arms. */
function fileJson(path: string, hits: readonly number[], arms: readonly [number, number] = [1, 1]) {
  const statementMap: Record<string, unknown> = {};
  const s: Record<string, number> = {};
  hits.forEach((h, i) => {
    statementMap[String(i)] = {
      start: { line: i + 1, column: 0 },
      end: { line: i + 1, column: 9 },
    };
    s[String(i)] = h;
  });
  return {
    [`${ROOT}/${path}`]: {
      statementMap,
      s,
      branchMap: {
        '0': {
          locations: [
            { start: { line: 1, column: 0 }, end: { line: 1, column: 5 } },
            { start: { line: 2, column: 0 }, end: { line: 2, column: 5 } },
            {},
          ],
        },
      },
      b: { '0': [arms[0], arms[1], 0] },
    },
  };
}

const parse = (json: unknown): Merged => parseCoverage(json, ROOT);

const floors = (over: Partial<Floors> = {}): Floors => ({
  packages: { 'packages/core': { lines: 50, branches: 50 } },
  carriers: [],
  carrierExceptions: [],
  ...over,
});

describe('parseCoverage and mergeCoverage', () => {
  it('counts lines and branch arms and ignores arms without a position', () => {
    const m = parse(fileJson('packages/core/src/a.ts', [1, 0], [1, 0]));
    const f = m.get('packages/core/src/a.ts');
    expect(f?.lines.get(1)).toBe(true);
    expect(f?.lines.get(2)).toBe(false);
    expect(f?.branches.size).toBe(2);
  });

  it('a line or arm covered by either run is covered in the merge', () => {
    const unit = parse(fileJson('packages/core/src/a.ts', [1, 0], [1, 0]));
    const integration = parse(fileJson('packages/core/src/a.ts', [0, 3], [0, 4]));
    const merged = mergeCoverage([unit, integration]).get('packages/core/src/a.ts');
    expect([...(merged?.lines.values() ?? [])]).toEqual([true, true]);
    expect([...(merged?.branches.values() ?? [])]).toEqual([true, true]);
  });

  it('drops files outside the repository', () => {
    expect(parse({ '/elsewhere/x.ts': fileJson('x.ts', [1])[`${ROOT}/x.ts`] }).size).toBe(0);
  });
});

describe('floors (T-808 AC 1)', () => {
  it('fails a package below its floor and a package with no floor', () => {
    const m = mergeCoverage([parse(fileJson('packages/core/src/a.ts', [1, 0, 0, 0], [0, 0]))]);
    const errors = checkFloors(m, floors());
    expect(errors.some((e) => e.includes('packages/core: lines 25%'))).toBe(true);
    const other = mergeCoverage([parse(fileJson('packages/new/src/a.ts', [1]))]);
    expect(checkFloors(other, floors()).join()).toContain('packages/new: no floor');
  });

  it('passes at the floor', () => {
    const m = mergeCoverage([parse(fileJson('packages/core/src/a.ts', [1, 0], [1, 0]))]);
    expect(checkFloors(m, floors())).toEqual([]);
  });
});

describe('ratchet (T-808 AC 2)', () => {
  const base = floors({ packages: { 'packages/core': { lines: 90, branches: 80 } } });
  it('rejects a lowered or removed floor', () => {
    const lowered = floors({ packages: { 'packages/core': { lines: 89, branches: 80 } } });
    expect(checkRatchet(base, lowered, false).join()).toContain('line floor lowered 90 -> 89');
    expect(checkRatchet(base, floors({ packages: {} }), false).join()).toContain('floor removed');
  });
  it('allows raising, a new package, the first floors file and the override label', () => {
    const raised = floors({
      packages: {
        'packages/core': { lines: 91, branches: 80 },
        'packages/x': { lines: 1, branches: 1 },
      },
    });
    expect(checkRatchet(base, raised, false)).toEqual([]);
    expect(checkRatchet(null, floors({ packages: {} }), false)).toEqual([]);
    expect(checkRatchet(base, floors({ packages: {} }), true)).toEqual([]);
  });
});

describe('carriers (T-808 AC 3)', () => {
  const m = mergeCoverage([parse(fileJson('packages/db/src/a.ts', [1, 0, 0, 0], [1, 0]))]);
  const carriers = floors({ carriers: ['packages/db'] });
  it('requires 90 lines and 80 branches or a dated exception', () => {
    expect(checkCarriers(m, carriers, '2026-12-24').join()).toContain('needs 90/80');
    const ex = floors({
      carriers: ['packages/db'],
      carrierExceptions: [{ path: 'packages/db', until: '2027-02-28', reason: 'tracked' }],
    });
    expect(checkCarriers(m, ex, '2026-12-24')).toEqual([]);
    expect(checkCarriers(m, ex, '2027-03-01').join()).toContain('expired');
  });
  it('flags a carrier path with no source and an exception for a non-carrier', () => {
    const bad = floors({
      carriers: ['packages/nope'],
      carrierExceptions: [{ path: 'packages/db', until: '2027-02-28', reason: 'x' }],
    });
    const errors = checkCarriers(m, bad, '2026-12-24').join();
    expect(errors).toContain('no measured source');
    expect(errors).toContain('not a listed carrier');
  });
});

describe('changed lines', () => {
  const added = (file: string, from: number, n: number): string =>
    [
      `diff --git a/${file} b/${file}`,
      `--- /dev/null`,
      `+++ b/${file}`,
      `@@ -0,0 +${from},${n} @@`,
      ...Array.from({ length: n }, (_, i) => `+line ${i}`),
    ].join('\n');

  it('parses added line numbers per file', () => {
    const m = parseAddedLines(
      `${added('packages/core/src/a.ts', 5, 3)}\n${added('docs/x.md', 1, 2)}`,
    );
    expect(m.get('packages/core/src/a.ts')).toEqual([5, 6, 7]);
    expect(m.get('docs/x.md')).toEqual([1, 2]);
  });

  it('fails a PR that adds an untested 40-line module (T-808 AC 4)', () => {
    const cov = parse(
      fileJson(
        'packages/core/src/fresh.ts',
        Array.from({ length: 40 }, () => 0),
      ),
    );
    const r = changedLines(cov, parseAddedLines(added('packages/core/src/fresh.ts', 1, 40)));
    expect(r).toMatchObject({ coverable: 40, covered: 0 });
    expect(checkChanged(r).join()).toContain('changed lines: 0%');
  });

  it('passes at 80% and ignores lines that carry no statement', () => {
    const hits = Array.from({ length: 10 }, (_, i) => (i < 8 ? 1 : 0));
    const cov = parse(fileJson('packages/core/src/ok.ts', hits));
    const r = changedLines(cov, parseAddedLines(added('packages/core/src/ok.ts', 1, 14)));
    expect(r.coverable).toBe(10);
    expect(checkChanged(r)).toEqual([]);
  });

  it('only counts source under apps/*/src and packages/*/src', () => {
    expect(packageOf('packages/core/src/a.ts')).toBe('packages/core');
    expect(packageOf('tools/ci/coverage.ts')).toBeNull();
  });
});

describe('baseChecks fails closed', () => {
  const head = floors();
  const merged = mergeCoverage([parse(fileJson('packages/core/src/a.ts', [1, 1]))]);
  const reader = (over: Partial<GitReader> = {}): GitReader => ({
    exists: () => true,
    show: () => JSON.stringify(head),
    diff: () => '',
    ...over,
  });

  it('passes when everything is readable', () => {
    expect(baseChecks('origin/main', head, merged, false, reader()).errors).toEqual([]);
  });

  it('fails when the base floors file exists but cannot be read', () => {
    const r = baseChecks('origin/main', head, merged, false, reader({ show: () => null }));
    expect(r.errors.join()).toContain('ratchet cannot run');
  });

  it('fails when the diff cannot be read', () => {
    const r = baseChecks('origin/main', head, merged, false, reader({ diff: () => null }));
    expect(r.errors.join()).toContain('changed-lines rule cannot run');
  });

  it('skips the ratchet only when the floors file is absent on the base', () => {
    const r = baseChecks('origin/main', head, merged, false, reader({ exists: () => false }));
    expect(r.errors).toEqual([]);
  });

  it('notes the override and rejects it when the floors file did not change', () => {
    const same = baseChecks('origin/main', head, merged, true, reader());
    expect(same.notes.join()).toContain('override');
    expect(same.errors.join()).toContain('unchanged in this PR');
    const lowered = floors({ packages: { 'packages/core': { lines: 10, branches: 10 } } });
    const ok = baseChecks('origin/main', lowered, merged, true, reader());
    expect(ok.errors).toEqual([]);
  });
});
