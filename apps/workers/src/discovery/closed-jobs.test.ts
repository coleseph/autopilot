/**
 * T-706 review: the SQL policy (migration 0049, recreated by later ones such as 0060) lists the states the closed-job sweep may see. That
 * list must be exactly the set of states from which `raise_needs_you` is legal, or a row in a listed
 * state that the event rejects is skipped on every run and blocks the oldest slots forever.
 */
import { PRE_SUBMIT_STATES, TRANSITIONS } from '@autopilot/core';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const MIGRATIONS = fileURLToPath(new URL('../../../../packages/db/migrations/', import.meta.url));
const POLICY = 'CREATE POLICY "applications_job_closure_select"';

/** The policy as the last migration that (re)creates it defines it. */
function latestPolicySql(): string {
  const files = readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  const texts = files.map((f) => readFileSync(join(MIGRATIONS, f), 'utf8'));
  const last = texts.filter((t) => t.includes(POLICY)).at(-1) ?? '';
  return last.slice(last.lastIndexOf(POLICY));
}

describe('closed-job sweep state list', () => {
  it('equals the states raise_needs_you can leave, in the SQL policy', () => {
    const sql = latestPolicySql();
    const m = /"state" IN \(([^)]*)\)/u.exec(sql);
    expect(m).not.toBeNull();
    const listed = [...(m?.[1] ?? '').matchAll(/'([a-z_]+)'/gu)].map((x) => x[1]).sort();
    expect(listed).toEqual([...TRANSITIONS.raise_needs_you.from].sort());
    expect(listed).toEqual([...PRE_SUBMIT_STATES].sort());
  });
});
