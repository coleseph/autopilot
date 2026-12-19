/**
 * T-727 AC 1: `drizzle-kit generate` on main produces no diff. Migrations are hand-written, so
 * this holds only while `migrations/meta` carries a snapshot of the current Drizzle schema. When a
 * schema change fails this test, refresh the baseline (docs/runbooks/migrations.md).
 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const PKG = fileURLToPath(new URL('..', import.meta.url));
const META = join(PKG, 'migrations/meta');

describe('drizzle snapshot chain (T-727)', () => {
  it('is one snapshot chain: a single snapshot, its parent the empty root', () => {
    const snaps = readdirSync(META).filter((f) => f.endsWith('_snapshot.json'));
    expect(snaps).toHaveLength(1);
    const snap = JSON.parse(readFileSync(join(META, snaps[0] ?? ''), 'utf8')) as {
      prevId: string;
    };
    expect(snap.prevId).toBe('00000000-0000-0000-0000-000000000000');
  });

  it('generate on main finds nothing to migrate', () => {
    const out = mkdtempSync(join(PKG, '.drizzle-probe-'));
    try {
      cpSync(join(PKG, 'migrations'), out, { recursive: true });
      const r = spawnSync('npx', ['drizzle-kit', 'generate', '--name', 'probe'], {
        cwd: PKG,
        env: { ...process.env, DRIZZLE_OUT: relative(PKG, out) },
        encoding: 'utf8',
        timeout: 90_000,
      });
      expect(`${r.stdout}${r.stderr}`).toContain('No schema changes, nothing to migrate');
      expect(readdirSync(out).filter((f) => f.includes('probe'))).toEqual([]);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, 120_000);
});
