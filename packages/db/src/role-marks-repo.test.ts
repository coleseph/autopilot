import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { listRoleMarks, ROLE_MARK_LIMIT, setRoleMark } from './role-marks-repo.js';
import type { Tx } from './tx.js';

const dialect = new PgDialect();
const ROLE = 'r1';

/** A transaction that records each statement and answers from a script keyed by a piece of its text. */
function fake(answers: Record<string, { rows: unknown[] }>) {
  const seen: string[] = [];
  const tx = {
    execute: (q: SQL) => {
      const built = dialect.sqlToQuery(q);
      seen.push(built.sql);
      const key = Object.keys(answers).find((k) => built.sql.includes(k));
      return Promise.resolve(answers[key ?? ''] ?? { rows: [] });
    },
  } as unknown as Tx;
  return { tx, seen };
}

describe('role marks repository (T-962)', () => {
  it('says no such role when the id is not a role, and writes nothing', async () => {
    const { tx, seen } = fake({});
    expect(await setRoleMark(tx, 'u', ROLE, 'hidden', true)).toEqual({
      result: 'no_such_role',
      roleId: ROLE,
      changed: false,
    });
    expect(seen).toHaveLength(1);
  });

  it('clears on the role asked for and on its survivor', async () => {
    const { tx, seen } = fake({ 'FROM job_roles': { rows: [{ id: 'survivor' }] } });
    expect(await setRoleMark(tx, 'u', ROLE, 'hidden', false)).toEqual({
      result: 'removed',
      roleId: 'survivor',
      changed: false,
    });
    expect(seen[1]).toContain('DELETE FROM user_role_marks');
  });

  it('adds under the person’s lock and refuses a new mark past the limit', async () => {
    const roles = { rows: [{ id: ROLE }] };
    const full = fake({
      'FROM job_roles': roles,
      'count(*)': { rows: [{ n: String(ROLE_MARK_LIMIT), here: '0' }] },
    });
    expect((await setRoleMark(full.tx, 'u', ROLE, 'hidden', true)).result).toBe('limit');
    expect(full.seen.some((t) => t.includes('pg_advisory_xact_lock'))).toBe(true);
    expect(full.seen.some((t) => t.includes('INSERT INTO'))).toBe(false);
    // A mark that is already there is not counted against the limit.
    const there = fake({
      'FROM job_roles': roles,
      'count(*)': { rows: [{ n: String(ROLE_MARK_LIMIT), here: '1' }] },
    });
    expect((await setRoleMark(there.tx, 'u', ROLE, 'hidden', true)).result).toBe('set');
    expect(there.seen.some((t) => t.includes('ON CONFLICT'))).toBe(true);
  });

  it('lists role ids from the rows', async () => {
    const { tx } = fake({ 'FROM user_role_marks': { rows: [{ role_id: 'a' }, { role_id: 'b' }] } });
    expect(await listRoleMarks(tx, 'u', 'saved')).toEqual(['a', 'b']);
  });
});
