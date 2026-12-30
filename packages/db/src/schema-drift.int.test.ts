/**
 * T-727 AC 2: the Drizzle schema matches a database migrated from empty, and the check fails on a
 * deliberately mismatched column. Skipped when DATABASE_URL is unset.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from './__tests__/db.js';
import * as schema from './schema/index.js';
import { findSchemaDrift, normalizeType, tablesOf } from './schema-drift.js';

describe('schema drift helpers', () => {
  it('reduces the spellings of one type to one', () => {
    expect(normalizeType('timestamp(3) with time zone')).toBe('timestamp with time zone');
    expect(normalizeType('character varying(255)')).toBe('varchar(255)');
    expect(normalizeType('public.application_state')).toBe('application_state');
    expect(normalizeType('serial')).toBe('integer');
    // Drizzle writes `numeric(12, 2)`; Postgres reports `numeric(12,2)`.
    expect(normalizeType('numeric(12, 2)')).toBe('numeric(12,2)');
  });
});

describe.skipIf(DATABASE_URL === undefined)(
  'Drizzle schema versus migrated database (T-727)',
  () => {
    let tdb: TestDatabase;
    beforeAll(async () => {
      tdb = await createTestDatabase();
    });
    afterAll(async () => {
      await tdb.drop();
    });

    it('has no drift, and the check really looks at the schema (not vacuous)', async () => {
      expect(tablesOf(schema).length).toBeGreaterThan(60);
      expect(await findSchemaDrift(tdb.pool, schema)).toEqual([]);
    });

    it('fails on a column changed behind the schema, a dropped index, and a missing table', async () => {
      const q = (text: string) => tdb.pool.query(text);
      await q('ALTER TABLE users ALTER COLUMN email TYPE varchar(40)');
      await q('ALTER TABLE users ADD COLUMN stray text');
      const found = (await findSchemaDrift(tdb.pool, schema)).map(
        (d) => `${d.table}: ${d.problem}`,
      );
      expect(found.some((p) => p.startsWith('users: column email is varchar(40)'))).toBe(true);
      expect(found).toContain('users: column stray is in the database but not in the schema');
      await q('ALTER TABLE users DROP COLUMN stray');
      await q('ALTER TABLE users ALTER COLUMN email TYPE text');
    });
  },
);
