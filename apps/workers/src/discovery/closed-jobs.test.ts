/**
 * T-706 review: the SQL policy of migration 0049 lists the states the closed-job sweep may see. That
 * list must be exactly the set of states from which `raise_needs_you` is legal, or a row in a listed
 * state that the event rejects is skipped on every run and blocks the oldest slots forever.
 */
import { PRE_SUBMIT_STATES, TRANSITIONS } from '@autopilot/core';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const MIGRATION = fileURLToPath(
  new URL(
    '../../../../packages/db/migrations/0049_t706_closed_job_applications.sql',
    import.meta.url,
  ),
);

describe('closed-job sweep state list', () => {
  it('equals the states raise_needs_you can leave, in the SQL policy', () => {
    const sql = readFileSync(MIGRATION, 'utf8');
    const m = /"state" IN \(([^)]*)\)/u.exec(sql);
    expect(m).not.toBeNull();
    const listed = [...(m?.[1] ?? '').matchAll(/'([a-z_]+)'/gu)].map((x) => x[1]).sort();
    expect(listed).toEqual([...TRANSITIONS.raise_needs_you.from].sort());
    expect(listed).toEqual([...PRE_SUBMIT_STATES].sort());
  });
});
