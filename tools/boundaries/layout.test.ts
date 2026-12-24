// T-819 AC 1: adding a package without a doc 04 line and a boundary rule fails.
import { createRequire } from 'node:module';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { check, readLayout, renderLayout, workspaceUnits } from './layout.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const cruiser = createRequire(import.meta.url)(join(ROOT, '.dependency-cruiser.cjs')) as {
  forbidden: { name: string }[];
};

describe('workspace layout (T-819 AC 1)', () => {
  it('lists every app and package, and doc 04 section 2 matches it', () => {
    expect(check()).toEqual([]);
  });

  it('has one boundary rule per unit', () => {
    const names = new Set(cruiser.forbidden.map((r) => r.name));
    for (const unit of workspaceUnits()) {
      expect(names.has(`allowed-imports-${unit.replace('/', '-')}`), unit).toBe(true);
    }
  });

  it('renders one table row per unit', () => {
    const rows = renderLayout(readLayout())
      .split('\n')
      .filter((l) => l.startsWith('| `'));
    expect(rows).toHaveLength(workspaceUnits().length);
  });

  it('fails on a new package with no entry and no doc line', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'layout-'));
    try {
      mkdirSync(join(tmp, 'tools/boundaries'), { recursive: true });
      mkdirSync(join(tmp, 'docs/plan'), { recursive: true });
      cpSync(join(ROOT, 'tools/boundaries/layout.json'), join(tmp, 'tools/boundaries/layout.json'));
      cpSync(join(ROOT, 'docs/plan/04_ARCHITECTURE.md'), join(tmp, 'docs/plan/04_ARCHITECTURE.md'));
      for (const u of workspaceUnits()) {
        mkdirSync(join(tmp, u), { recursive: true });
        writeFileSync(join(tmp, u, 'package.json'), '{}');
      }
      expect(check(tmp)).toEqual([]);
      mkdirSync(join(tmp, 'packages/newthing'));
      writeFileSync(join(tmp, 'packages/newthing/package.json'), '{}');
      expect(check(tmp)).toEqual(['packages/newthing: not in tools/boundaries/layout.json']);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
