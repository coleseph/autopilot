import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  createSavedSearch,
  deleteSavedSearch,
  listSavedSearches,
  SAVED_SEARCH_LIMIT,
  updateSavedSearch,
} from './saved-search-repo.js';
import type { Tx } from './tx.js';

const dialect = new PgDialect();
const RAW = {
  id: 'id1',
  name: 'n',
  filters: { q: 'x' },
  cadence: 'daily',
  by_email: false,
  by_push: true,
  paused: false,
  // Raw `execute` hands timestamps back as text, as Postgres sends them.
  created_at: '2026-12-31 00:00:00+00',
};

/** A transaction that records each statement with its parameters and answers from a script. */
function fake(answers: Record<string, { rows: unknown[]; rowCount?: number }>) {
  const seen: { text: string; params: unknown[] }[] = [];
  const tx = {
    execute: (q: SQL) => {
      const built = dialect.sqlToQuery(q);
      seen.push({ text: built.sql, params: built.params });
      const key = Object.keys(answers).find((k) => built.sql.includes(k));
      return Promise.resolve(answers[key ?? ''] ?? { rows: [] });
    },
  } as unknown as Tx;
  return { tx, seen };
}

describe('saved search repository (T-963)', () => {
  it('lists the person’s searches, oldest first, as camel-cased rows', async () => {
    const { tx, seen } = fake({ 'FROM saved_searches WHERE user_id': { rows: [RAW] } });
    expect(await listSavedSearches(tx, 'u')).toEqual([
      {
        id: 'id1',
        name: 'n',
        filters: { q: 'x' },
        cadence: 'daily',
        byEmail: false,
        byPush: true,
        paused: false,
        createdAt: new Date('2026-12-31T00:00:00Z'),
      },
    ]);
    expect(seen[0]?.text).toContain('ORDER BY created_at, id');
  });

  it('creates from the newest job in the index, under a per-person lock', async () => {
    const { tx, seen } = fake({
      'count(*)': { rows: [{ n: '3' }] },
      last_value: { rows: [{ last: '42' }] },
      'INSERT INTO saved_searches': { rows: [RAW] },
    });
    const row = await createSavedSearch(tx, 'u', {
      name: 'n',
      filters: { q: 'x' },
      cadence: 'daily',
      byEmail: false,
      byPush: true,
    });
    expect(row?.id).toBe('id1');
    expect(seen[0]?.text).toContain('pg_advisory_xact_lock');
    const insert = seen.find((s) => s.text.includes('INSERT INTO saved_searches'));
    expect(insert?.params).toContain(42);
    expect(insert?.params).toContain('{"q":"x"}');
  });

  it('refuses a search past the limit and writes nothing', async () => {
    const { tx, seen } = fake({ 'count(*)': { rows: [{ n: String(SAVED_SEARCH_LIMIT) }] } });
    const row = await createSavedSearch(tx, 'u', {
      name: 'n',
      filters: {},
      cadence: 'daily',
      byEmail: false,
      byPush: false,
    });
    expect(row).toBeNull();
    expect(seen.some((s) => s.text.includes('INSERT'))).toBe(false);
  });

  it('changed filters start again from the newest job; other changes keep the place', async () => {
    const a = fake({
      last_value: { rows: [{ last: '7' }] },
      'UPDATE saved_searches': { rows: [RAW] },
    });
    await updateSavedSearch(a.tx, 'u', 'id1', { filters: { q: 'y' } });
    expect(a.seen.some((s) => s.text.includes('last_value'))).toBe(true);
    const b = fake({ 'UPDATE saved_searches': { rows: [RAW] } });
    await updateSavedSearch(b.tx, 'u', 'id1', { paused: true });
    expect(b.seen.some((s) => s.text.includes('last_value'))).toBe(false);
    expect(b.seen[0]?.params).toContain(true);
  });

  it('a search that is not the person’s is null on update and false on delete', async () => {
    const { tx } = fake({ 'DELETE FROM': { rows: [], rowCount: 0 } });
    expect(await updateSavedSearch(tx, 'u', 'nope', { name: 'z' })).toBeNull();
    expect(await deleteSavedSearch(tx, 'u', 'nope')).toBe(false);
    const ok = fake({ 'DELETE FROM': { rows: [], rowCount: 1 } });
    expect(await deleteSavedSearch(ok.tx, 'u', 'id1')).toBe(true);
  });
});
