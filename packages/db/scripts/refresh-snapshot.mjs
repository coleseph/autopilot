#!/usr/bin/env node
/**
 * Rewrites the single drizzle baseline snapshot in migrations/meta from the current Drizzle
 * schema (T-727). Migrations are hand-written, so run this after a schema change, in the same PR,
 * then `pnpm --filter @autopilot/db exec vitest run src/snapshot-chain.test.ts`.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';

const pkg = fileURLToPath(new URL('..', import.meta.url));
const meta = join(pkg, 'migrations/meta');
const out = mkdtempSync(join(pkg, '.drizzle-probe-'));
try {
  const r = spawnSync('npx', ['drizzle-kit', 'generate', '--name', 'baseline'], {
    cwd: pkg,
    env: { ...process.env, DRIZZLE_OUT: relative(pkg, out) },
    stdio: 'inherit',
  });
  if (r.status !== 0) process.exit(r.status ?? 1);
  const snapshot = readFileSync(join(out, 'meta/0000_snapshot.json'), 'utf8');
  const journal = JSON.parse(readFileSync(join(meta, '_journal.json'), 'utf8'));
  const idx = String(journal.entries.length - 1).padStart(4, '0');
  for (const f of readdirSync(meta)) if (f.endsWith('_snapshot.json')) rmSync(join(meta, f));
  writeFileSync(join(meta, `${idx}_snapshot.json`), snapshot);
  process.stdout.write(`wrote migrations/meta/${idx}_snapshot.json\n`);
} finally {
  rmSync(out, { recursive: true, force: true });
}
