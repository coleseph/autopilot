/**
 * T-821 on real Postgres with the real Greenhouse connector and a fake transport: a refresh stores
 * every posting from the list with no detail call and queues the details in its own commit; the
 * detail step then reads them in batches. A changed posting keeps what its detail wrote until the
 * new detail lands, and a worker that stops mid-board loses at most the batch it held.
 */
import { Readable } from 'node:stream';
import { postingFormState, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import {
  ConnectorRegistry,
  createDiscoveryRuntime,
  greenhouseConnector,
  type Transport,
} from '@autopilot/sources';
import { originIt } from '@autopilot/observability/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { claimDetails, readDetailBatch, type DetailStepOptions } from './detail-step.js';
import { runDiscovery, sys } from './tick.js';

const it = originIt(vitestIt);

interface Posting {
  title: string;
  updated: string;
  /** Yearly pay in whole dollars, as the detail serves it. */
  pay: number;
  /** What the detail call answers instead of the posting. */
  detail?: 'gone' | 'broken' | 'challenge' | 'down' | undefined;
}

function server(slug: string, postings: Map<number, Posting>) {
  const calls = { list: 0, detail: [] as number[] };
  const json = (body: unknown, status = 200) => ({
    status,
    headers: { 'content-type': 'application/json' },
    body: Readable.from([Buffer.from(JSON.stringify(body))]),
  });
  const transport: Transport = (req) => {
    const path = req.url.pathname;
    if (path === `/v1/boards/${slug}/jobs`) {
      calls.list += 1;
      return Promise.resolve(
        json({
          jobs: [...postings].map(([id, p]) => ({
            id,
            title: p.title,
            absolute_url: `https://boards.greenhouse.io/${slug}/jobs/${String(id)}`,
            updated_at: p.updated,
            content: `<p>About the ${p.title} role.</p>`,
            location: { name: 'Remote - US' },
          })),
        }),
      );
    }
    const id = Number(path.split('/').at(-1));
    const p = postings.get(id);
    calls.detail.push(id);
    if (p === undefined || p.detail === 'gone') return Promise.resolve(json({}, 404));
    if (p.detail === 'down') return Promise.resolve(json({}, 503));
    if (p.detail === 'broken') return Promise.resolve(json({ questions: 'none' }));
    if (p.detail === 'challenge')
      return Promise.resolve({
        status: 403,
        headers: { 'content-type': 'text/html', 'cf-mitigated': 'challenge' },
        body: Readable.from([Buffer.from('<title>Just a moment...</title>')]),
      });
    return Promise.resolve(
      json({
        id,
        title: p.title,
        questions: [
          { label: 'Email', required: true, fields: [{ name: 'email', type: 'input_text' }] },
        ],
        pay_input_ranges: [
          { min_cents: p.pay * 100, max_cents: (p.pay + 20_000) * 100, currency_type: 'USD' },
        ],
      }),
    );
  };
  return { transport, calls };
}

describe.skipIf(DATABASE_URL === undefined)('T-821 list first, details afterwards', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const registry = new ConnectorRegistry([greenhouseConnector]);
  let rigs = 0;
  const q = <T extends object>(text: string, args: unknown[] = []) => tdb.pool.query<T>(text, args);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  const rig = async (slug: string, count: number) => {
    const postings = new Map<number, Posting>();
    // Posting ids are unique per hiring system, so every board of this file gets its own range.
    rigs += 1;
    const base = rigs * 1000;
    const id = (n: number): number => base + n;
    for (let n = 1; n <= count; n += 1) {
      const i = id(n);
      postings.set(i, {
        title: `Engineer ${String(n)}`,
        updated: '2026-12-01T00:00:00Z',
        pay: 100_000,
      });
    }
    const s = server(slug, postings);
    const runtime = createDiscoveryRuntime({
      userAgent: 'AutopilotBot/0.1 (+https://autopilot.example/bot)',
      transport: s.transport,
      resolve: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
      hostPolicy: { maxConcurrent: 4, minIntervalMs: 0 },
    });
    const board = await q<{ id: string }>(
      "INSERT INTO company_boards (ats, slug) VALUES ('greenhouse', $1) RETURNING id",
      [slug],
    );
    const boardId = board.rows[0]?.id ?? '';
    const refresh = async () => {
      await q(
        'UPDATE company_boards SET last_checked_at = NULL, due_at = NULL, etag = NULL WHERE id = $1',
        [boardId],
      );
      return runDiscovery(data, registry, runtime);
    };
    const step = (worker = 'w1'): DetailStepOptions => ({
      data,
      registry,
      runtime,
      lane: 'ats_feed',
      worker,
      leaseSeconds: 120,
      limit: 10,
      now: () => new Date(),
      timers: {
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        clearTimeout: (h) => {
          clearTimeout(h as NodeJS.Timeout);
        },
      },
    });
    const jobs = () =>
      q<{
        external_id: string;
        title: string;
        pay_min: string | null;
        version: number;
        content_hash: string;
        has_form: boolean;
        description_text: string | null;
      }>(
        `SELECT (external_id::int % 1000)::text AS external_id, title, pay_min, version, content_hash, description_text,
                form_schema_id IS NOT NULL AS has_form
           FROM jobs WHERE board_id = $1 ORDER BY external_id::int`,
        [boardId],
      ).then((r) => r.rows);
    const queue = () =>
      q<{ external_id: string; reason: string; state: string; leased: boolean }>(
        `SELECT (j.external_id::int % 1000)::text AS external_id, dq.reason, dq.state, dq.leased_by IS NOT NULL AS leased
           FROM posting_detail_queue dq JOIN jobs j ON j.id = dq.job_id
          WHERE dq.board_id = $1 ORDER BY j.external_id::int`,
        [boardId],
      ).then((r) => r.rows);
    const formState = async (n: string) => {
      const job = await q<{ id: string }>(
        'SELECT id FROM jobs WHERE board_id = $1 AND external_id = $2',
        [boardId, String(id(Number(n)))],
      );
      return sys(data, 'test', (tx) => postingFormState(tx, job.rows[0]?.id ?? ''));
    };
    return {
      posting: (n: number) => postings.get(id(n)),
      postings,
      calls: s.calls,
      boardId,
      refresh,
      step,
      jobs,
      queue,
      formState,
    };
  };

  it('a refresh stores every posting with no detail call, and the details follow in batches', async () => {
    const r = await rig('listfirst', 25);
    expect(await r.refresh()).toMatchObject({ ok: 1, jobs: 25 });
    expect(r.calls).toEqual({ list: 1, detail: [] });
    const stored = await r.jobs();
    expect(stored).toHaveLength(25);
    expect(stored.every((j) => j.pay_min === null && !j.has_form && j.version === 1)).toBe(true);
    expect(stored[0]?.description_text).toBe('About the Engineer 1 role.');
    expect((await r.queue()).map((x) => x.reason)).toEqual(Array.from({ length: 25 }, () => 'new'));
    expect(await r.formState('1')).toBe('reading');

    const first = await readDetailBatch(r.step());
    expect(first).toMatchObject({ claimed: 10, read: 10, stop: null, ats: 'greenhouse' });
    expect(r.calls.detail).toHaveLength(10);
    expect(await r.queue()).toHaveLength(15);
    expect(await readDetailBatch(r.step())).toMatchObject({ claimed: 10, read: 10 });
    expect(await readDetailBatch(r.step())).toMatchObject({ claimed: 5, read: 5 });
    expect(await readDetailBatch(r.step())).toBeNull();
    const read = await r.jobs();
    expect(read.every((j) => j.pay_min === '100000' && j.has_form && j.version === 2)).toBe(true);
    expect(await r.formState('1')).toBe('ready');
    // Every detail was asked for exactly once.
    expect(new Set(r.calls.detail).size).toBe(25);
    expect(r.calls.detail).toHaveLength(25);
  });

  it('T-821 AC 2: a worker stopped mid-board loses at most one batch, and the next claim continues', async () => {
    const r = await rig('stopped', 25);
    await r.refresh();
    expect(await readDetailBatch(r.step('w1'))).toMatchObject({ read: 10 });
    // The worker claims its second batch and dies before it commits.
    const held = await claimDetails(r.step('w1'));
    expect(held?.items).toHaveLength(10);
    const before = (await r.jobs()).filter((j) => j.has_form).length;
    expect(before).toBe(10);
    // While the dead worker's lease runs, another worker takes nothing of this board.
    expect(await readDetailBatch(r.step('w2'))).toBeNull();
    await q(
      "UPDATE posting_detail_queue SET lease_until = now() - interval '1 second' WHERE leased_by = 'w1'",
    );
    // After it, the next claims continue: the 10 committed postings are never read again.
    const callsBefore = r.calls.detail.length;
    let read = 0;
    for (;;) {
      const done = await readDetailBatch(r.step('w2'));
      if (done === null) break;
      read += done.read;
    }
    expect(read).toBe(15);
    expect(r.calls.detail.length - callsBefore).toBe(15);
    expect((await r.jobs()).every((j) => j.has_form && j.pay_min === '100000')).toBe(true);
    expect(await r.queue()).toEqual([]);
  });

  it('a changed posting keeps what its detail wrote, and its old form is not usable until the new detail lands', async () => {
    const r = await rig('changed', 3);
    await r.refresh();
    await readDetailBatch(r.step());
    const before = (await r.jobs())[1];
    const p = r.posting(2);
    if (p === undefined || before === undefined) throw new Error('rig');
    p.title = 'Staff Engineer 2';
    p.updated = '2026-12-20T00:00:00Z';
    p.pay = 150_000;
    expect(await r.refresh()).toMatchObject({ ok: 1, jobs: 1 });
    const listed = (await r.jobs())[1];
    // The list wrote the title; pay, the content hash and the version wait for the detail.
    expect(listed).toMatchObject({
      title: 'Staff Engineer 2',
      pay_min: '100000',
      has_form: true,
      version: before.version,
      content_hash: before.content_hash,
    });
    expect(await r.queue()).toEqual([
      { external_id: '2', reason: 'changed', state: 'waiting', leased: false },
    ]);
    expect(await r.formState('2')).toBe('reading');
    expect(await r.formState('1')).toBe('ready');
    expect(await readDetailBatch(r.step())).toMatchObject({ claimed: 1, read: 1 });
    const after = (await r.jobs())[1];
    expect(after).toMatchObject({ pay_min: '150000', version: before.version + 1 });
    expect(after?.content_hash).not.toBe(before.content_hash);
    expect(await r.formState('2')).toBe('ready');
  });

  it('one unreadable or closed detail costs only that posting; a server error gives the rest back', async () => {
    const r = await rig('mixed', 4);
    const set = (id: number, detail: Posting['detail']) => {
      const p = r.posting(id);
      if (p !== undefined) p.detail = detail;
    };
    set(2, 'broken');
    set(3, 'gone');
    await r.refresh();
    expect(await readDetailBatch(r.step())).toMatchObject({
      claimed: 4,
      read: 2,
      unreadable: 1,
      gone: 1,
      stop: null,
    });
    expect(await r.queue()).toEqual([
      { external_id: '2', reason: 'new', state: 'waiting', leased: false },
      { external_id: '3', reason: 'new', state: 'gone', leased: false },
    ]);
    expect(await r.formState('3')).toBe('gone');
    // Both are still stored, open, from the list.
    expect((await r.jobs()).map((j) => j.title)).toHaveLength(4);

    const down = await rig('down', 3);
    const p = down.posting(2);
    if (p !== undefined) p.detail = 'down';
    await down.refresh();
    const done = await readDetailBatch(down.step());
    expect(done).toMatchObject({ claimed: 3, stop: 'transit' });
    expect((done?.read ?? 0) + (done?.released ?? 0)).toBe(3);
    // Nothing is given up for a failure in transit, and the rows wait before the next try.
    expect((await down.queue()).every((x) => x.state === 'waiting' && !x.leased)).toBe(true);
    expect(await readDetailBatch(down.step())).toBeNull();
  });

  it('a bot check on a detail request pauses the board and is never retried', async () => {
    const r = await rig('checked', 5);
    for (const [, x] of r.postings) x.detail = 'challenge';
    await r.refresh();
    const done = await readDetailBatch(r.step());
    expect(done).toMatchObject({ claimed: 5, read: 0, stop: 'refused' });
    // One request met the check; the other four postings were not asked for.
    expect(r.calls.detail).toHaveLength(1);
    const board = await q<{ paused_reason: string; paused: boolean; pause_count: number }>(
      'SELECT paused_reason, paused_until > now() AS paused, pause_count FROM company_boards WHERE id = $1',
      [r.boardId],
    );
    expect(board.rows[0]).toEqual({ paused_reason: 'bot_check', paused: true, pause_count: 1 });
    const events = await q<{ kind: string; reason: string }>(
      'SELECT kind, reason FROM crawl_board_events WHERE board_id = $1',
      [r.boardId],
    );
    expect(events.rows).toEqual([{ kind: 'paused', reason: 'bot_check' }]);
    // The rows are back, unleased, and no claim touches a paused board.
    expect((await r.queue()).every((x) => x.state === 'waiting' && !x.leased)).toBe(true);
    expect(await readDetailBatch(r.step())).toBeNull();
    expect(r.calls.detail).toHaveLength(1);
  });
});
