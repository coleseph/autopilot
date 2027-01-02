/**
 * T-101 security acceptance S1/S2: the Drizzle schema and the T-005
 * classification register describe the same tables and columns, and every
 * E/K/H column has a ciphertext/hash type.
 */
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { loadRegister, NOT_IN_DRIZZLE, VIEWS } from '../__tests__/register.js';
import * as schema from './index.js';

// Views are in the register and in the database checks, but Drizzle does not model them.
const register = loadRegister().filter((t) => !VIEWS.has(t.name));
const drizzleTables = new Map(
  (Object.values(schema) as unknown[])
    .filter((v): v is PgTable => v instanceof PgTable)
    .map((t) => {
      const cfg = getTableConfig(t);
      return [cfg.name, cfg] as const;
    }),
);

describe('Drizzle schema matches the classification register', () => {
  it('has exactly the register tables (minus engine-owned ones)', () => {
    const expected = register.map((t) => t.name).filter((n) => !NOT_IN_DRIZZLE.has(n));
    expect([...drizzleTables.keys()].sort()).toEqual(expected.sort());
  });

  it.each(register.filter((t) => !NOT_IN_DRIZZLE.has(t.name)).map((t) => [t.name, t] as const))(
    '%s: same columns, no extras or omissions',
    (name, table) => {
      const cfg = drizzleTables.get(name);
      expect(cfg, `${name} missing from Drizzle`).toBeDefined();
      const actual = (cfg?.columns ?? []).map((c) => c.name).sort();
      expect(actual).toEqual(table.cols.map((c) => c.name).sort());
    },
  );

  it.each(
    register.flatMap((t) =>
      t.cols
        .filter((c) => /[EKH]/.test(c.flags) && !NOT_IN_DRIZZLE.has(t.name))
        .map((c) => [`${t.name}.${c.name}`, t.name, c] as const),
    ),
  )('%s is stored as bytea ciphertext/hash', (_label, tableName, col) => {
    const column = drizzleTables.get(tableName)?.columns.find((c) => c.name === col.name);
    expect(column?.getSQLType()).toBe('bytea');
    if (col.flags.includes('E')) expect(col.name.startsWith('enc_')).toBe(true);
  });

  it('every user-owned table has a user_id column (users is keyed by id)', () => {
    for (const t of register.filter((r) => r.owner === 'user')) {
      const cols = drizzleTables.get(t.name)?.columns.map((c) => c.name) ?? [];
      expect(cols, t.name).toContain(t.name === 'users' ? 'id' : 'user_id');
    }
  });
});
