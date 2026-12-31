/**
 * T-706 integration tests (real Postgres 16): a posting closes only after two complete listings without
 * it, six hours apart; a listing that would close a large share of a board is held, then confirmed or healed; a job that returns resets.
 */
import type { TermsFlags } from '@autopilot/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import { ensureJobSources, upsertDiscoveredJobs, type DiscoveredJob } from './discovery.js';
import { reconcileBoardListing } from './job-closure.js';
import { withSystemTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
const terms: TermsFlags = {
  v: 1,
  source: 'fixture_ats',
  access: 'public_api',
  automatedApply: 'allowed',
  attributionRequired: false,
  rawRetentionDays: 90,
  reviewedAt: '2026-12-19',
};
const job = (n: number): DiscoveredJob => ({
  externalId: `job-${String(n)}`,
  canonicalUrl: `https://boards.example/acme/${String(n)}`,
  title: `Engineer ${String(n)}`,
  descriptionText: `Build things, role ${String(n)}`,
  termsFlags: terms,
});

describe.skipIf(DATABASE_URL === undefined)('T-706 closing postings that leave a board', () => {
  let tdb: TestDatabase;
  let db: Database;
  let sourceId = '';
  let boardId = '';
  const sys = <T>(fn: Parameters<typeof withSystemTx<T>>[2]) =>
    withSystemTx(db, { scope: 'discovery', reason: 'test', trace: testTraceOrigin() }, fn);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'worker');
  });
  afterAll(async () => {
    await tdb.drop();
  });
  beforeEach(async () => {
    await tdb.pool.query('DELETE FROM jobs');
    await tdb.pool.query('DELETE FROM company_boards');
    boardId = (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO company_boards (ats, slug) VALUES ('fixture', 'acme') RETURNING id",
      )
    ).rows[0]?.id as string;
    sourceId = (
      await sys((tx) =>
        ensureJobSources(tx, [{ key: 'fixture_ats', name: 'Fixture', terms, licenceNote: 'test' }]),
      )
    ).get('fixture_ats') as string;
  });

  /** One complete listing of the board containing exactly these jobs. */
  const listing = (ids: readonly number[]) =>
    sys(async (tx) => {
      await upsertDiscoveredJobs(tx, { sourceId, boardId, jobs: ids.map(job) });
      return reconcileBoardListing(tx, boardId, [
        { sourceId, externalIds: ids.map((n) => job(n).externalId) },
      ]);
    });
  /** Moves the first absence of every counting job back in time, as if `hours` had passed. */
  const age = (hours: number) =>
    tdb.pool.query(
      `UPDATE jobs SET first_missing_at = first_missing_at - make_interval(hours => $1)
       WHERE first_missing_at IS NOT NULL`,
      [hours],
    );
  const state = async () =>
    Object.fromEntries(
      (
        await tdb.pool.query<{ external_id: string; closed: boolean; missing_count: number }>(
          'SELECT external_id, closed_at IS NOT NULL AS closed, missing_count FROM jobs',
        )
      ).rows.map((r) => [r.external_id, r]),
    );

  it('closes a job absent from two complete listings six hours apart, and not from one', async () => {
    await listing([1, 2, 3, 4]);
    const first = await listing([1, 2, 3]); // job 4 missing once
    expect(first).toMatchObject({ closedJobIds: [], markedMissing: 1, held: false });
    expect((await state())['job-4']).toMatchObject({ closed: false, missing_count: 1 });
    // A second absence within six hours does not count.
    expect((await listing([1, 2, 3])).closedJobIds).toEqual([]);
    expect((await state())['job-4']?.closed).toBe(false);
    await age(7);
    const second = await listing([1, 2, 3]);
    expect(second.closedJobIds).toHaveLength(1);
    const s = await state();
    expect(s['job-4']?.closed).toBe(true);
    for (const id of ['job-1', 'job-2', 'job-3']) expect(s[id]?.closed).toBe(false);
  });

  it('resets a job that comes back, so a later single absence closes nothing', async () => {
    await listing([1, 2, 3, 4]);
    await listing([1, 2, 3]);
    await age(7);
    await listing([1, 2, 3, 4]); // back before its second absence
    expect((await state())['job-4']).toMatchObject({ closed: false, missing_count: 0 });
    await listing([1, 2, 3]);
    await age(7);
    expect((await listing([1, 2, 3, 4])).closedJobIds).toEqual([]); // 4 is back again
    expect((await state())['job-4']?.closed).toBe(false);
  });

  it('reopens a closed job that returns to the board', async () => {
    await listing([1, 2, 3, 4]);
    await listing([1, 2, 3]);
    await age(7);
    await listing([1, 2, 3]);
    expect((await state())['job-4']?.closed).toBe(true);
    await listing([1, 2, 3, 4]);
    expect((await state())['job-4']).toMatchObject({ closed: false, missing_count: 0 });
  });

  const twelve = Array.from({ length: 12 }, (_, i) => i + 1);
  const held = (): Promise<boolean> =>
    tdb.pool
      .query<{ held: boolean }>(
        'SELECT listing_held_at IS NOT NULL AS held FROM company_boards WHERE id = $1',
        [boardId],
      )
      .then((r) => r.rows[0]?.held ?? false);
  const ageHold = (hours: number) =>
    tdb.pool.query(
      `UPDATE company_boards SET listing_held_at = listing_held_at - make_interval(hours => $1)
       WHERE id = $2`,
      [hours, boardId],
    );

  it('holds a listing that would close a large share of a board, then heals on a normal listing', async () => {
    await listing(twelve);
    await listing([1]); // 11 missing once: nothing is due yet, so nothing is held
    expect(await held()).toBe(false);
    await age(7);
    const out = await listing([1]); // 11 of 12 would close
    expect(out).toMatchObject({ held: true, closedJobIds: [], markedMissing: 0 });
    expect(Object.values(await state()).every((j) => !j.closed)).toBe(true);
    expect(await held()).toBe(true);
    // A repeated bad listing inside the window neither closes nor moves the flag's timestamp.
    expect((await listing([1])).held).toBe(true);
    // A normal listing afterwards resets the jobs and clears the flag.
    await listing(twelve);
    expect(await held()).toBe(false);
    expect(Object.values(await state()).every((j) => !j.closed && j.missing_count === 0)).toBe(
      true,
    );
  });

  it('applies a held mass close once a later complete listing confirms it', async () => {
    await listing(twelve);
    await listing([1]);
    await age(7);
    expect((await listing([1])).held).toBe(true);
    await ageHold(7);
    const out = await listing([1]);
    expect(out).toMatchObject({ held: false, massCloseConfirmed: true });
    expect(out.closedJobIds).toHaveLength(11);
    expect(await held()).toBe(false);
  });

  it('closes a one-job board and a board whose every job is gone', async () => {
    await listing([1]);
    await listing([]); // reconcile still runs when called directly; the tick never calls it for empty lists
    await age(7);
    expect((await listing([])).closedJobIds).toHaveLength(1);
    await tdb.pool.query('DELETE FROM jobs');
    await listing([1, 2, 3, 4]);
    await listing([]);
    await age(7);
    expect((await listing([])).closedJobIds).toHaveLength(4);
  });

  it('closes up to half of a larger board without a hold, but holds above it', async () => {
    await listing(twelve);
    await listing(twelve.slice(0, 6));
    await age(7);
    expect((await listing(twelve.slice(0, 6))).closedJobIds).toHaveLength(6);
    await tdb.pool.query('DELETE FROM jobs');
    await listing(twelve);
    await listing(twelve.slice(0, 5));
    await age(7);
    expect((await listing(twelve.slice(0, 5))).held).toBe(true);
  });

  it('never closes a job that was absent from fewer than two listings (property)', async () => {
    const all = [1, 2, 3, 4, 5, 6, 7, 8];
    const absences = new Map<number, number>(all.map((n) => [n, 0]));
    let seed = 42;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    await listing(all);
    for (let step = 0; step < 40; step += 1) {
      const present = all.filter(() => rnd() < 0.85);
      if (present.length === 0) continue; // an empty listing never reaches the closer
      for (const n of all) if (!present.includes(n)) absences.set(n, (absences.get(n) ?? 0) + 1);
      for (const n of present) absences.set(n, 0);
      if (rnd() < 0.5) await age(7);
      await listing(present);
      const s = await state();
      for (const n of all) {
        if (s[`job-${String(n)}`]?.closed) expect(absences.get(n) ?? 0).toBeGreaterThanOrEqual(2);
      }
      // Reopen everything the model still counts as present, as the real upsert does.
    }
  });
});
