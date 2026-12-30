/**
 * T-821, what the review of #855 found, on real Postgres with the real Greenhouse connector: a
 * stored form only counts as ready when it was read for the listing now stored, and one posting
 * that keeps failing costs only itself.
 */
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { originIt } from '@autopilot/observability/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { readDetailBatch } from './detail-step.js';
import { listFirstRigs } from './list-first-rig.js';

const it = originIt(vitestIt);
const HOUR = 3600_000;

describe.skipIf(DATABASE_URL === undefined)('T-821 list first: forms that cannot be used', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const q = <T extends object>(text: string, args: unknown[] = []) => tdb.pool.query<T>(text, args);
  const { rig } = listFirstRigs({ q, data: () => data });

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('T-821 AC 4: a changed posting whose new form cannot be converted never reads as ready with the old form', async () => {
    const r = await rig('unconverted', 2);
    await r.refresh();
    await readDetailBatch(r.step());
    expect(await r.formState('2')).toBe('ready');
    const p = r.posting(2);
    if (p === undefined) throw new Error('rig');
    p.updated = '2026-12-20T00:00:00Z';
    p.pay = 150_000;
    p.detail = 'form_too_long';
    await r.refresh();
    expect(await r.formState('2')).toBe('reading');
    // Each answer arrives and its form cannot be converted: unreadable twice, then given up.
    expect(await readDetailBatch(r.step())).toMatchObject({ claimed: 1, read: 0, unreadable: 1 });
    expect(await r.formState('2')).toBe('reading');
    r.clock.aheadMs = 3 * HOUR;
    expect(await readDetailBatch(r.step())).toMatchObject({ read: 0, unreadable: 1 });
    r.clock.aheadMs = 8 * HOUR;
    expect(await readDetailBatch(r.step())).toMatchObject({ read: 0, gaveUp: 1 });
    expect(await r.queue()).toEqual([
      { external_id: '2', reason: 'changed', state: 'given_up', leased: false },
    ]);
    // The old form is still stored and is never the answer; the pay the detail stated is kept.
    expect(await r.formState('2')).toBe('on_page');
    expect((await r.jobs())[1]).toMatchObject({ has_form: true, pay_min: '150000' });
    expect(await r.formState('1')).toBe('ready');
  });

  it('T-821 AC 4: a posting that closes while its detail waits and then comes back is queued again', async () => {
    const r = await rig('returns', 12);
    await r.refresh();
    await readDetailBatch(r.step());
    await readDetailBatch(r.step());
    const p = r.posting(2);
    if (p === undefined) throw new Error('rig');
    const id = [...r.postings.keys()][1] as number;
    p.updated = '2026-12-20T00:00:00Z';
    await r.refresh();
    expect(await r.formState('2')).toBe('reading');
    // It leaves the list, is counted missing, and closes once the closure rule has decided.
    r.postings.delete(id);
    await r.refresh();
    await q(
      "UPDATE jobs SET first_missing_at = now() - interval '7 hours' WHERE board_id = $1 AND missing_count >= 1",
      [r.boardId],
    );
    await r.refresh();
    const closed = await q<{ closed: boolean }>(
      'SELECT closed_at IS NOT NULL AS closed FROM jobs WHERE board_id = $1 AND external_id = $2',
      [r.boardId, String(id)],
    );
    expect(closed.rows).toEqual([{ closed: true }]);
    expect(await r.queue()).toEqual([]);
    // It comes back with the very same list entry: the form stored is from before the change.
    r.postings.set(id, p);
    await r.refresh();
    expect(await r.queue()).toMatchObject([{ external_id: '2', state: 'waiting' }]);
    expect(await r.formState('2')).toBe('reading');
    expect(await readDetailBatch(r.step())).toMatchObject({ claimed: 1, read: 1 });
    expect(await r.formState('2')).toBe('ready');
  });

  it('a posting listed in two places moves its version exactly as a posting in one place does', async () => {
    // Review of #855: the detail commit hashes the one stored location string, the list step the
    // listing's. If the two differed, the first read would bump the version with nothing changed.
    const r = await rig('twoplaces', 2);
    const two = r.posting(2);
    if (two === undefined) throw new Error('rig');
    two.location = 'New York, NY; London, United Kingdom';
    const versions = async () => (await r.jobs()).map((j) => j.version);
    await r.refresh();
    const listed = await versions();
    expect(listed[1]).toBe(listed[0]);
    // The first read adds the pay the detail states: one bump each, for that reason alone.
    expect(await readDetailBatch(r.step())).toMatchObject({ claimed: 2, read: 2 });
    const read = await versions();
    expect(read).toEqual(listed.map((v) => v + 1));
    const hashes = (await r.jobs()).map((j) => j.content_hash);
    // The list entries change (a new `updated_at`) and the details answer what they did before:
    // both are read again and nothing moves.
    for (const n of [1, 2]) {
      const p = r.posting(n);
      if (p !== undefined) p.updated = '2026-12-20T00:00:00Z';
    }
    await r.refresh();
    expect(await r.queue()).toMatchObject([{ reason: 'changed' }, { reason: 'changed' }]);
    expect(await readDetailBatch(r.step())).toMatchObject({ claimed: 2, read: 2 });
    expect(await versions()).toEqual(read);
    expect((await r.jobs()).map((j) => j.content_hash)).toEqual(hashes);
    const stored = await q<{ location: string }>(
      'SELECT location FROM jobs WHERE board_id = $1 ORDER BY external_id::int',
      [r.boardId],
    );
    expect(stored.rows[1]?.location).toBe('New York, NY; London, United Kingdom');
  });

  it('one posting that always answers an error does not keep the others from being read', async () => {
    const r = await rig('onebad', 10);
    const bad = r.posting(5);
    if (bad === undefined) throw new Error('rig');
    bad.detail = 'refused_422';
    await r.refresh();
    const first = await readDetailBatch(r.step());
    expect(first).toMatchObject({ claimed: 10, stop: 'transit' });
    // Only the posting that failed is counted as failed.
    expect(await r.failures()).toEqual([{ external_id: '5', transit_failures: 1 }]);
    // The others come back after a short pause, before the failed one, and are all read.
    r.clock.aheadMs = 31_000;
    // (Rows are read in id order, so the bad one may have been asked last: then none is left.)
    const second = await readDetailBatch(r.step());
    if (first?.read === 9) expect(second).toBeNull();
    else expect(second).toMatchObject({ stop: null, released: 0 });
    expect((first?.read ?? 0) + (second?.read ?? 0)).toBe(9);
    expect(await r.queue()).toEqual([
      { external_id: '5', reason: 'new', state: 'waiting', leased: false },
    ]);
    expect((await r.jobs()).filter((j) => j.has_form)).toHaveLength(9);
    // The bad one keeps backing off alone and is never given up for it.
    r.clock.aheadMs = 2 * 60_000;
    expect(await readDetailBatch(r.step())).toMatchObject({ claimed: 1, stop: 'transit' });
    expect(await r.failures()).toEqual([{ external_id: '5', transit_failures: 2 }]);
  });

  it('a 410 for one posting is gone, like a 404', async () => {
    const r = await rig('gone410', 2);
    const p = r.posting(1);
    if (p === undefined) throw new Error('rig');
    p.detail = 'gone_410';
    await r.refresh();
    expect(await readDetailBatch(r.step())).toMatchObject({ read: 1, gone: 1, stop: null });
    expect(await r.formState('1')).toBe('gone');
  });
});
