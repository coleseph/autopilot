import pg from 'pg';
import { describe, expect, it } from 'vitest';

// T-003 AC 3: the integration job must run against a real Postgres 16 with pgvector.
// In CI a missing DATABASE_URL is a failure, so the job cannot go green without a database.
const inCi = process.env['CI'] === 'true';
const url = process.env['DATABASE_URL'];

describe.skipIf(!inCi && url === undefined)('postgres is real', () => {
  it('has DATABASE_URL in CI', () => {
    expect(url, 'DATABASE_URL must be set in CI').toBeTruthy();
  });

  it('is PostgreSQL 16 with pgvector', async () => {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      const v = await client.query<{ version: string }>('select version() as version');
      expect(v.rows[0]?.version.startsWith('PostgreSQL 16')).toBe(true);
      await client.query('create extension if not exists vector');
      const r = await client.query<{ v: string }>("select '[1,2]'::vector::text as v");
      expect(r.rows[0]?.v).toBe('[1,2]');
    } finally {
      await client.end();
    }
  });
});
