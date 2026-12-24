/**
 * T-716 upload scan: clean files are promoted from the pinned version, EICAR goes to review, bad
 * content is discarded, and every failure leaves the file pending with nothing in documents.
 */
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { createEicarScanner, EICAR, type Scanner } from '@autopilot/files';
import { EmfMetricExporter, initMetrics } from '@autopilot/observability';
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { createLimiter, runFilesScan, type RunStep } from './scan.js';
import type { ScanStore } from './scan-store.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
class MemoryScanStore implements ScanStore {
  readonly versions = new Map<string, Uint8Array>(); // `${key}@${versionId}`
  readonly clean = new Map<string, { bytes: Uint8Array; tags: Record<string, string> }>();
  readonly review = new Set<string>();
  reads = 0;
  /** Makes `stream` stop this many bytes short, as a dropped connection would. */
  truncateBy = 0;
  put(key: string, versionId: string, bytes: Uint8Array) {
    this.versions.set(`${key}@${versionId}`, bytes);
  }
  private get(key: string, versionId: string) {
    return this.versions.get(`${key}@${versionId}`);
  }
  headVersion(key: string, versionId: string) {
    const b = this.get(key, versionId);
    return Promise.resolve(b ? { sizeBytes: b.length } : null);
  }
  readRange(key: string, versionId: string, start: number, end: number) {
    this.reads += 1;
    return Promise.resolve((this.get(key, versionId) ?? new Uint8Array()).slice(start, end + 1));
  }
  async *stream(key: string, versionId: string) {
    this.reads += 1;
    const b = this.get(key, versionId) ?? new Uint8Array();
    const end = b.length - this.truncateBy;
    for (let i = 0; i < end; i += 7) yield b.slice(i, Math.min(i + 7, end));
    await Promise.resolve();
  }
  copyToClean(key: string, versionId: string, tags: Readonly<Record<string, string>>) {
    this.clean.set(key, { bytes: this.get(key, versionId) ?? new Uint8Array(), tags: { ...tags } });
    return Promise.resolve();
  }
  copyToReview(key: string) {
    this.review.add(key);
    return Promise.resolve();
  }
  deleteVersion(key: string, versionId: string) {
    this.versions.delete(`${key}@${versionId}`);
    return Promise.resolve();
  }
}

const pdf = new TextEncoder().encode('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF');
const eicarPdf = new TextEncoder().encode(`%PDF-1.7\n${EICAR}\n%%EOF`);

describe.skipIf(DATABASE_URL === undefined)('T-716 runFilesScan', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const user = randomUUID();
  const scanner: Scanner = createEicarScanner();
  const row = async (
    purpose: string,
    filename: string,
    over: { versionId?: string | null; attempts?: number; status?: string } = {},
  ) => {
    const id = randomUUID();
    const key = `users/${user}/${purpose}/${id}`;
    const versionId = over.versionId === undefined ? 'v1' : over.versionId;
    await tdb.pool.query(
      `INSERT INTO files (id, user_id, purpose, object_key, original_filename, sha256, scan_status,
                          scan_requested_at, scan_version_id, scan_attempts)
       VALUES ($1, $2, $3, $4, $5, 'x', $6, now(), $7, $8)`,
      [id, user, purpose, key, filename, over.status ?? 'pending', versionId, over.attempts ?? 0],
    );
    return { id, key };
  };
  const state = async (id: string) =>
    (
      await tdb.pool.query<{
        scan_status: string;
        mime_sniffed: string | null;
        size_bytes: string | null;
        sha256: string;
        scan_attempts: number;
      }>(
        'SELECT scan_status, mime_sniffed, size_bytes, sha256, scan_attempts FROM files WHERE id = $1',
        [id],
      )
    ).rows[0];
  const audits = async (action: string) =>
    (await tdb.pool.query('SELECT 1 FROM audit_events WHERE action = $1', [action])).rowCount;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      'wos_fscan',
      'fscan@example.test',
    ]);
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('promotes a clean file from the pinned version and removes the quarantine copy', async () => {
    const store = new MemoryScanStore();
    const f = await row('resume', 'cv.pdf');
    store.put(f.key, 'v1', pdf);
    const out = await runFilesScan({ data, store, scanner }, { fileId: f.id, userId: user });
    expect(out).toEqual({ kind: 'clean', sizeBytes: pdf.length });
    expect(store.clean.get(f.key)?.bytes).toEqual(pdf);
    expect(store.versions.size).toBe(0);
    const s = await state(f.id);
    expect(s).toMatchObject({ scan_status: 'clean', mime_sniffed: 'application/pdf' });
    expect(Number(s?.size_bytes)).toBe(pdf.length);
    expect(s?.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('tags promoted audio for 24 h retention and checks only its header', async () => {
    const store = new MemoryScanStore();
    const f = await row('audio', 'a.ogg');
    store.put(f.key, 'v1', new Uint8Array([...new TextEncoder().encode('OggS'), 0, 0, 0, 0, 0]));
    expect(
      await runFilesScan({ data, store, scanner }, { fileId: f.id, userId: user }),
    ).toMatchObject({
      kind: 'clean',
    });
    expect(store.clean.get(f.key)?.tags).toEqual({ retention: '24h' });
  });

  it('moves an infected file to review, marks it quarantined, audits it, never promotes it', async () => {
    const store = new MemoryScanStore();
    const f = await row('resume', 'bad.pdf');
    store.put(f.key, 'v1', eicarPdf);
    const out = await runFilesScan({ data, store, scanner }, { fileId: f.id, userId: user });
    expect(out).toEqual({ kind: 'quarantined' });
    expect(store.review.has(f.key)).toBe(true);
    expect(store.clean.size).toBe(0);
    expect((await state(f.id))?.scan_status).toBe('quarantined');
    expect(await audits('file.quarantined')).toBe(1);
  });

  it('discards a file whose content does not match its type, and audits it', async () => {
    const store = new MemoryScanStore();
    const f = await row('resume', 'cv.pdf');
    store.put(f.key, 'v1', new TextEncoder().encode('just some text, not a pdf'));
    const out = await runFilesScan({ data, store, scanner }, { fileId: f.id, userId: user });
    expect(out).toEqual({ kind: 'rejected', reason: 'content' });
    expect(await state(f.id)).toBeUndefined();
    expect(store.versions.size).toBe(0);
    expect(store.clean.size).toBe(0);
    expect(await audits('file.rejected')).toBe(1);
  });

  it('discards an unlisted extension', async () => {
    const store = new MemoryScanStore();
    const f = await row('resume', 'cv.exe');
    store.put(f.key, 'v1', pdf);
    expect(await runFilesScan({ data, store, scanner }, { fileId: f.id, userId: user })).toEqual({
      kind: 'rejected',
      reason: 'type',
    });
  });

  it('treats a stream shorter than head said as a failed scan, never clean', async () => {
    const store = new MemoryScanStore();
    store.truncateBy = 5;
    const f = await row('resume', 'cv.pdf');
    store.put(f.key, 'v1', pdf);
    await expect(
      runFilesScan({ data, store, scanner }, { fileId: f.id, userId: user }),
    ).rejects.toThrow(/byte count/);
    expect((await state(f.id))?.scan_status).toBe('pending');
    expect(store.clean.size).toBe(0);
    expect(store.versions.size).toBe(1);
  });

  it('leaves the file pending and promotes nothing when the scanner is down (AC 3)', async () => {
    const store = new MemoryScanStore();
    const down: Scanner = {
      scan: () => Promise.reject(new Error('clamd down')),
      scanStream: () => Promise.reject(new Error('clamd down')),
    };
    const f = await row('resume', 'cv.pdf');
    store.put(f.key, 'v1', pdf);
    await expect(
      runFilesScan({ data, store, scanner: down }, { fileId: f.id, userId: user }),
    ).rejects.toThrow('clamd down');
    expect((await state(f.id))?.scan_status).toBe('pending');
    expect(store.clean.size).toBe(0);
  });

  it('never promotes bytes it did not scan: a changed pin leaves the row alone', async () => {
    const store = new MemoryScanStore();
    const f = await row('resume', 'cv.pdf');
    store.put(f.key, 'v1', pdf);
    // The row is re-pinned to another version while the scan is between steps.
    const run: RunStep = async (name, fn) => {
      const out = await fn();
      if (name === 'stream')
        await tdb.pool.query("UPDATE files SET scan_version_id = 'v2' WHERE id = $1", [f.id]);
      return out;
    };
    expect(
      await runFilesScan({ data, store, scanner }, { fileId: f.id, userId: user }, run),
    ).toEqual({
      kind: 'stale',
    });
    expect((await state(f.id))?.scan_status).toBe('pending');
  });

  it('stops at the attempts cap and reads nothing; skips rows that are not pending', async () => {
    const store = new MemoryScanStore();
    const capped = await row('resume', 'cv.pdf', { attempts: 5 });
    store.put(capped.key, 'v1', pdf);
    expect(
      await runFilesScan({ data, store, scanner }, { fileId: capped.id, userId: user }),
    ).toEqual({
      kind: 'gave_up',
    });
    const done = await row('resume', 'cv.pdf', { status: 'clean' });
    expect(await runFilesScan({ data, store, scanner }, { fileId: done.id, userId: user })).toEqual(
      {
        kind: 'skipped',
      },
    );
    const unpinned = await row('resume', 'cv.pdf', { versionId: null });
    expect(
      await runFilesScan({ data, store, scanner }, { fileId: unpinned.id, userId: user }),
    ).toEqual({
      kind: 'skipped',
    });
    expect(store.reads).toBe(0);
    expect((await state(capped.id))?.scan_attempts).toBe(5);
  });

  it('overwrites a stale same-size copy with the pinned version, never trusting it', async () => {
    const store = new MemoryScanStore();
    const f = await row('resume', 'cv.pdf');
    const v2 = new TextEncoder().encode('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOX');
    expect(v2.length).toBe(pdf.length);
    // A stale promote of an earlier version left a same-size copy at the key.
    store.clean.set(f.key, { bytes: pdf, tags: {} });
    store.put(f.key, 'v1', v2);
    const out = await runFilesScan({ data, store, scanner }, { fileId: f.id, userId: user });
    expect(out).toMatchObject({ kind: 'clean' });
    expect(store.clean.get(f.key)?.bytes).toEqual(v2);
    const s = await state(f.id);
    expect(s?.sha256).toBe(createHash('sha256').update(v2).digest('hex'));
    expect(s?.scan_attempts).toBe(1);
  });

  it('is gone, not clean, when the pinned version no longer exists', async () => {
    const store = new MemoryScanStore();
    const f = await row('resume', 'cv.pdf');
    expect(await runFilesScan({ data, store, scanner }, { fileId: f.id, userId: user })).toEqual({
      kind: 'stale',
    });
    expect((await state(f.id))?.scan_status).toBe('pending');
  });
  it('counts each finished scan by outcome, and every failed attempt as error (T-718)', async () => {
    const docs: Record<string, unknown>[] = [];
    const meters = initMetrics({
      mode: 'emf',
      service: 'workers',
      intervalMs: 3_600_000,
      exporter: new EmfMetricExporter({
        write: (l) => docs.push(JSON.parse(l) as Record<string, unknown>),
      }),
    });
    const down: Scanner = {
      scan: () => Promise.reject(new Error('clamd down')),
      scanStream: () => Promise.reject(new Error('clamd down')),
    };
    const go = async (name: string, content: Uint8Array, sc: Scanner = scanner) => {
      const store = new MemoryScanStore();
      const f = await row('resume', name);
      store.put(f.key, 'v1', content);
      return runFilesScan({ data, store, scanner: sc }, { fileId: f.id, userId: user }).catch(
        () => null,
      );
    };
    await go('a.pdf', pdf);
    await go('b.pdf', eicarPdf);
    await go('c.pdf', new TextEncoder().encode('not a pdf'));
    await go('d.pdf', pdf, down);
    await meters.shutdown();
    const by = Object.fromEntries(
      docs.filter((d) => 'files.scans' in d).map((d) => [String(d['outcome']), d['files.scans']]),
    );
    expect(by).toEqual({ clean: 1, infected: 1, rejected: 1, error: 1 });
    for (const d of docs.filter((x) => 'files.scans' in x))
      expect(Object.keys(d).sort()).toEqual(['_aws', 'files.scans', 'outcome']);
  });
});

describe('createLimiter', () => {
  it('never runs more than max at once and runs every call', async () => {
    const limit = createLimiter(2);
    let active = 0;
    let peak = 0;
    const work = async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active -= 1;
      return 1;
    };
    const results = await Promise.all(Array.from({ length: 7 }, () => limit(work)));
    expect(results).toHaveLength(7);
    expect(peak).toBe(2);
  });
});
