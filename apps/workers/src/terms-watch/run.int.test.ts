/**
 * The weekly terms watcher against a real database on a worker login (T-953 D5). A page that
 * changes, a page that only changes a script nonce, three failures in a row and a re-read date that
 * is due each leave the right task rows, and no register entry, confirmation or grant moves.
 */
import { createHash } from 'node:crypto';
import type { DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import { originIt } from '@autopilot/observability/testing';
import type { Fetcher, FetchResult } from '@autopilot/sources';
import { afterAll, beforeAll, describe, expect, it as vitestIt, vi } from 'vitest';
import { runTermsWatch } from './run.js';
import type { TermsWatchTarget } from './targets.js';

const it = originIt(vitestIt);
const URL_A = 'https://www.lever.co/legal/terms-of-service';
const target: TermsWatchTarget = {
  url: URL_A,
  entries: [{ key: 'lever', rereadBy: '2027-06-23' }],
};
const page = (body: string, nonce = 'n1') =>
  `<html><head></head><body><script nonce="${nonce}">1</script>${body}</body></html>`;

function reply(html: string | null, status = 200, type = 'text/html; charset=utf-8'): FetchResult {
  return {
    status,
    url: URL_A,
    notModified: false,
    headers: { 'content-type': type },
    body: Buffer.from(html ?? ''),
    redirects: [],
  };
}

describe.skipIf(DATABASE_URL === undefined)('terms.watch on the worker login (T-953)', () => {
  let tdb: TestDatabase;
  let data: DataAccess & { close(): Promise<void> };
  const log = { info: vi.fn(), warn: vi.fn() };
  let week = 0;
  const run = (answer: () => FetchResult | Error, t: readonly TermsWatchTarget[] = [target]) => {
    const fetcher: Fetcher = () => {
      const r = answer();
      return r instanceof Error ? Promise.reject(r) : Promise.resolve(r);
    };
    week += 1;
    return runTermsWatch({
      data,
      fetcher,
      log,
      targets: t,
      now: () => new Date(Date.UTC(2026, 11, 26 + week * 7)),
    });
  };
  const tasks = async (kind?: string) =>
    (
      await tdb.pool.query<{
        kind: string;
        old_hash: string | null;
        new_hash: string | null;
        entries: string[];
      }>(
        `SELECT kind, old_hash, new_hash, entries FROM terms_review_tasks ${kind ? `WHERE kind = '${kind}'` : ''} ORDER BY opened_at, kind`,
      )
    ).rows;
  const hash = (text: string) => createHash('sha256').update(text).digest('hex');

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 2 });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('records a baseline on the first fetch and opens no task', async () => {
    const summary = await run(() => reply(page('<p>You may send.</p>')));
    expect(summary).toEqual({ pages: 1, failed: 0, opened: 0 });
    const rows = await tdb.pool.query<{ text_hash: string; normalised_text: string }>(
      'SELECT text_hash, normalised_text FROM terms_page_snapshots',
    );
    expect(rows.rows).toEqual([
      { text_hash: hash('you may send.'), normalised_text: 'you may send.' },
    ]);
    expect(await tasks()).toEqual([]);
  });

  it('a page that only changes a script nonce opens no task', async () => {
    await run(() => reply(page('<p>You may send.</p>', 'zz9')));
    expect(await tasks()).toEqual([]);
  });

  it('a page that changes opens one changed task with both hashes, and a second change adds none', async () => {
    const summary = await run(() => reply(page('<p>You may NOT send.</p>')));
    expect(summary.opened).toBe(1);
    expect(await tasks()).toEqual([
      {
        kind: 'changed',
        old_hash: hash('you may send.'),
        new_hash: hash('you may not send.'),
        entries: ['lever'],
      },
    ]);
    expect((await run(() => reply(page('<p>Something else again.</p>')))).opened).toBe(0);
    expect(await tasks('changed')).toHaveLength(1);
  });

  it('a page that fails three runs in a row opens one unreachable task, then no more', async () => {
    const other: TermsWatchTarget = {
      url: 'https://www.ashbyhq.com/terms',
      entries: [{ key: 'ashby', rereadBy: '2027-06-23' }],
    };
    await run(() => reply(page('<p>ashby terms</p>')), [other]);
    const fail = [
      () => new Error('network down'),
      () => reply(null, 503),
      () => reply('<pdf>', 200, 'application/pdf'),
      () => new Error('still down'),
    ];
    const opened: number[] = [];
    for (const f of fail) opened.push((await run(f, [other])).opened);
    expect(opened).toEqual([0, 0, 1, 0]);
    expect(await tasks('unreachable')).toEqual([
      { kind: 'unreachable', old_hash: hash('ashby terms'), new_hash: null, entries: ['ashby'] },
    ]);
  });

  it('a re-read date 30 days away opens one reread_due task naming the due entries', async () => {
    const due: TermsWatchTarget = {
      url: 'https://jobs.workable.com/terms',
      entries: [{ key: 'workable', rereadBy: '2027-01-30' }],
    };
    expect((await run(() => reply(page('<p>w</p>')), [due])).opened).toBe(1);
    expect(await tasks('reread_due')).toEqual([
      { kind: 'reread_due', old_hash: null, new_hash: null, entries: ['workable'] },
    ]);
    expect((await run(() => reply(page('<p>w</p>')), [due])).opened).toBe(0);
  });

  it('moves no register entry, confirmation or grant, and keeps only the newest 12 fetches', async () => {
    for (let i = 0; i < 14; i += 1) await run(() => reply(page(`<p>edit ${String(i)}</p>`)));
    const kept = await tdb.pool.query<{ n: string }>(
      'SELECT count(*) AS n FROM terms_page_snapshots WHERE url = $1',
      [URL_A],
    );
    expect(Number(kept.rows[0]?.n)).toBe(12);
    for (const t of ['submission_terms_confirmations']) {
      const n = await tdb.pool.query<{ n: string }>(`SELECT count(*) AS n FROM ${t}`);
      expect(Number(n.rows[0]?.n)).toBe(0);
    }
    const granted = await tdb.pool.query<{ n: string }>(
      'SELECT count(*) AS n FROM staff_users WHERE terms_confirmer',
    );
    expect(Number(granted.rows[0]?.n)).toBe(0);
    expect(log.info).toHaveBeenCalledWith(
      'terms watch run',
      expect.objectContaining({ event: 'terms_watch.run' }),
    );
  });

  it('T-953 AC 4: a task open for 14 days or more logs one overdue line each run until it is closed', async () => {
    log.warn.mockClear();
    await run(() => reply(page('<p>edit 14</p>')));
    const lines = log.warn.mock.calls
      .map(([, f]) => f as { event?: string; outcome?: string; ageSeconds?: number })
      .filter((f) => f.event === 'terms_watch.task_overdue');
    expect(lines.map((f) => f.outcome)).toContain('changed');
    expect(lines.every((f) => (f.ageSeconds ?? 0) >= 14 * 86_400)).toBe(true);
  });
});
