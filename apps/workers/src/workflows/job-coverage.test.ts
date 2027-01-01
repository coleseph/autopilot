/** T-703 AC 3: every periodic-looking export is scheduled or has a documented reason. */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCHEDULED_JOB_NAMES } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { SCHEDULED_FUNCTIONS, UNSCHEDULED_FUNCTIONS } from './job-coverage.js';

const SRC = fileURLToPath(new URL('..', import.meta.url));
const EXPORT =
  /^export\s+(?:async\s+)?function\s+((?:run|flush|poll)[A-Za-z0-9]*|scheduleDueDeletions|reconcileBilling|reportMeterUsage|sendDigest)\b/gm;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === '__fixtures__' ? [] : sources(p);
    return /\.ts$/.test(e.name) && !/\.test\.ts$/.test(e.name) ? [p] : [];
  });
}

const found = new Map<string, string>();
for (const file of sources(SRC)) {
  for (const m of readFileSync(file, 'utf8').matchAll(EXPORT))
    found.set(m[1] ?? '', relative(SRC, file));
}

describe('scheduled job coverage (T-703 AC 3)', () => {
  it('finds the known periodic functions (the scan works)', () => {
    expect(found.get('runDiscovery')).toBe('discovery/tick.ts');
    expect(found.size).toBeGreaterThan(20);
  });

  it('every run*/flush*/poll* export is scheduled or has a reason and an owner', () => {
    const missing = [...found.keys()].filter(
      (n) => !(n in SCHEDULED_FUNCTIONS) && !(n in UNSCHEDULED_FUNCTIONS),
    );
    expect(missing).toEqual([]);
    for (const [n, u] of Object.entries(UNSCHEDULED_FUNCTIONS)) {
      expect(u.reason.length, n).toBeGreaterThan(10);
      expect(u.owner, n).toMatch(/^(T-\d{3,4}|CO-\d+)$/);
    }
  });

  it('no entry is stale: each listed function still exists, and is listed once', () => {
    for (const n of [...Object.keys(SCHEDULED_FUNCTIONS), ...Object.keys(UNSCHEDULED_FUNCTIONS)])
      expect(found.has(n), n).toBe(true);
    const both = Object.keys(SCHEDULED_FUNCTIONS).filter((n) => n in UNSCHEDULED_FUNCTIONS);
    expect(both).toEqual([]);
  });

  it('every job in SCHEDULED_JOBS has exactly one function behind it', () => {
    const jobs = Object.values(SCHEDULED_FUNCTIONS);
    expect([...jobs].sort()).toEqual([...SCHEDULED_JOB_NAMES].sort());
  });
});
