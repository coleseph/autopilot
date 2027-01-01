/**
 * T-887: the schema is split over files that refer to each other, so each reference is a function.
 * It runs only when it is read, and a split that points one at a table that is not there, or not
 * exported, would show up in the next generated migration and nowhere else.
 */
import { is } from 'drizzle-orm';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import * as schema from './index.js';

const tables = (Object.values(schema) as unknown[]).filter((v): v is PgTable => is(v, PgTable));
const names = new Set(tables.map((t) => getTableConfig(t).name));

describe('references between tables', () => {
  it('T-887: every foreign key names columns of a table the schema exports', () => {
    const broken = tables.flatMap((t) => {
      const { name, foreignKeys } = getTableConfig(t);
      return foreignKeys.flatMap((fk) => {
        const { columns, foreignColumns, foreignTable } = fk.reference();
        const ok =
          columns.length > 0 &&
          columns.length === foreignColumns.length &&
          names.has(getTableConfig(foreignTable).name);
        return ok ? [] : [`${name}: ${columns.map((c) => c.name).join(', ')}`];
      });
    });
    expect(broken).toEqual([]);
  });

  it('T-887: the tables split out of discovery.ts still belong to a job', () => {
    for (const t of [schema.jobRequirements, schema.jobKnockouts, schema.jobEmbeddings]) {
      const to = getTableConfig(t).foreignKeys.map(
        (fk) => getTableConfig(fk.reference().foreignTable).name,
      );
      expect(to, getTableConfig(t).name).toContain('jobs');
    }
  });
});
