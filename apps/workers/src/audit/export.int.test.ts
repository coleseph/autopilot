/**
 * CO-20 on real Postgres: the audit export job writes gzip JSONL objects with no raw user id,
 * chains them by SHA-256, moves the cursor only after the PUT, refuses to run beside a second
 * writer, stays under the object cap, and reports a day with a missing row.
 */
import { advanceAuditExport, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { createHash, randomUUID } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { AUDIT_EXPORT_LAG_ALARM_SECONDS } from '@autopilot/observability/alert-rules';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import {
  MAX_BODY_BYTES,
  MAX_ROWS,
  buildObject,
  runAuditExport,
  runAuditExportReconcile,
  type AuditSink,
} from './export.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const cursor = { seq: 0, lastSha256: null, oldestPendingSeconds: 0 };
const row = (i: number, text = 'x') => ({
  id: randomUUID(),
  at: `2026-03-01T00:00:${String(i % 60).padStart(2, '0')}.${String(i).padStart(6, '0')}Z`,
  line: { v: 1, stream: 'audit', n: i, text },
});

describe('buildObject (CO-20 object cap)', () => {
  it('cuts a batch at the row cap and at the byte cap, never above either', () => {
    const many = Array.from({ length: MAX_ROWS + 50 }, (_, i) => row(i));
    expect(buildObject('audit', cursor, many).used).toHaveLength(MAX_ROWS);
    const big = 'y'.repeat(300_000);
    const heavy = Array.from({ length: 20 }, (_, i) => row(i, big));
    const built = buildObject('audit', cursor, heavy);
    const text = gunzipSync(built.gz).toString();
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(MAX_BODY_BYTES + 1024);
    expect(built.used.length).toBeLessThan(20);
    expect(built.used.length).toBeGreaterThan(0);
    // The header says how many rows and where they start and end.
    const header = JSON.parse(text.split('\n')[0] ?? '{}') as Record<string, unknown>;
    expect(header).toMatchObject({
      v: 1,
      stream: 'audit',
      seq: 0,
      prev_sha256: null,
      count: built.used.length,
    });
    expect(createHash('sha256').update(text).digest('hex')).toBe(built.chainSha256);
    expect(built.key).toMatch(/^audit\/2026\/03\/01\/0000000000-[0-9a-f]{16}\.jsonl\.gz$/);
    expect(built.days).toEqual({ '2026-03-01': built.used.length });
  });

  it('refuses a single row above the cap and an empty batch', () => {
    expect(() => buildObject('audit', cursor, [row(1, 'z'.repeat(MAX_BODY_BYTES + 10))])).toThrow(
      /larger/,
    );
    expect(() => buildObject('audit', cursor, [])).toThrow();
  });
});

function createMemoryAuditSink(): AuditSink & {
  readonly objects: Map<string, { body: Uint8Array; chainSha256: string }>;
} {
  const objects = new Map<string, { body: Uint8Array; chainSha256: string }>();
  return {
    objects,
    put(obj) {
      objects.set(obj.key, { body: obj.body, chainSha256: obj.chainSha256 });
      return Promise.resolve();
    },
  };
}

describe.skipIf(DATABASE_URL === undefined)('audit export job (CO-20)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const alice = randomUUID();
  const q = (text: string, values: unknown[] = []) =>
    tdb.pool.query<Record<string, unknown>>(text, values);
  const audit = (when: string, n: number) =>
    q(
      `INSERT INTO audit_events (user_id, actor, action, target_type, target_id, created_at)
       VALUES ($1, $2, 'test.action', 'user', $3, $4)`,
      [alice, `user:${alice}`, alice, `${when}.${String(n).padStart(3, '0')}Z`],
    );
  const sink = createMemoryAuditSink();
  const events: { event: unknown; stream: unknown; ageSeconds?: unknown; count?: unknown }[] = [];
  const log = {
    info: (_m: string, f?: Record<string, unknown>) =>
      void events.push(f as (typeof events)[number]),
    warn: (_m: string, f?: Record<string, unknown>) =>
      void events.push(f as (typeof events)[number]),
  };
  const texts = () =>
    [...sink.objects.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, o]) => ({ key, text: gunzipSync(o.body).toString(), chain: o.chainSha256 }));

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    await q("INSERT INTO users (id, workos_user_id, email) VALUES ($1, 'w_ae', 'ae@x.test')", [
      alice,
    ]);
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('writes the old rows with pseudonyms only, then nothing on the next run', async () => {
    for (let i = 0; i < 3; i++) await audit('2026-03-01T10:00:00', i);
    const s = await runAuditExport({ data, sink, log });
    expect(s.rows).toBe(3);
    expect(s.objects).toBe(1);
    const [o] = texts();
    expect(o?.key).toMatch(/^audit\/2026\/03\/01\/0000000000-/);
    expect(o?.text).not.toContain(alice);
    expect(o?.text).toMatch(/u_[0-9a-f]{32}/);
    const lines = (o?.text ?? '')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines).toHaveLength(4);
    expect(lines[1]).toMatchObject({ stream: 'audit', action: 'test.action' });
    // Every run reports the lag per stream, so the alarm can tell a stopped job from an idle one.
    expect(events.filter((e) => e.event === 'audit.export.lag').map((e) => e.stream)).toEqual([
      'audit',
      'staff',
    ]);
    expect(events.find((e) => e.event === 'audit.export.lag')?.ageSeconds).toBeGreaterThan(0);
    expect(await runAuditExport({ data, sink, log })).toEqual({ objects: 0, rows: 0 });
    expect(sink.objects.size).toBe(1);
  });

  it('chains the next object to the last one by SHA-256', async () => {
    await audit('2026-03-02T10:00:00', 1);
    await runAuditExport({ data, sink, log });
    const [first, second] = texts();
    expect(sink.objects.size).toBe(2);
    const header = JSON.parse((second?.text ?? '').split('\n')[0] ?? '{}') as Record<
      string,
      unknown
    >;
    expect(header['seq']).toBe(1);
    expect(header['prev_sha256']).toBe(first?.chain);
    expect(
      createHash('sha256')
        .update(first?.text ?? '')
        .digest('hex'),
    ).toBe(first?.chain);
  });

  it('keeps rows on a failed write and sends them on the next run, in order', async () => {
    await audit('2026-03-03T10:00:00', 1);
    const failing: AuditSink = { put: () => Promise.reject(new Error('s3 down')) };
    await expect(runAuditExport({ data, sink: failing, log })).rejects.toThrow('s3 down');
    expect(events.filter((e) => e.event === 'audit.export.failed')).toEqual([
      { event: 'audit.export.failed', stream: 'audit' },
    ]);
    expect(sink.objects.size).toBe(2);
    const s = await runAuditExport({ data, sink, log });
    expect(s.rows).toBe(1);
    const latest = texts().at(-1);
    expect(JSON.parse((latest?.text ?? '').split('\n')[0] ?? '{}')).toMatchObject({ seq: 2 });
  });

  it('stops with an error when another writer moved the cursor during the run', async () => {
    await audit('2026-03-04T10:00:00', 1);
    const racing: AuditSink = {
      async put(o) {
        await sink.put(o);
        // Another writer advances the same cursor between this PUT and this writer's advance.
        await data.withSystemTx(
          { scope: 'audit_export', reason: 'test other writer', trace: testTraceOrigin() },
          (tx) =>
            advanceAuditExport(tx, {
              stream: 'audit',
              expectedSeq: 3,
              afterAt: '2026-03-04T10:00:00.001000Z',
              afterId: randomUUID(),
              sha256: 'c'.repeat(64),
              days: {},
            }),
        );
      },
    };
    await expect(runAuditExport({ data, sink: racing, log })).rejects.toThrow(/another writer/);
  });

  it('reconciles: a row behind the cursor that was never exported is reported as a gap day', async () => {
    expect((await runAuditExportReconcile({ data, log })).gaps).toEqual({ audit: [], staff: [] });
    // Commits late with an old timestamp, after the cursor moved past its day.
    await audit('2026-03-01T09:00:00', 9);
    const r = await runAuditExportReconcile({ data, log }, 60);
    expect(r.gaps.audit).toContain('2026-03-01');
    const gap = events.filter((e) => e.event === 'audit.export.gap');
    expect(gap.at(-2)).toMatchObject({ stream: 'audit', count: 1 });
    expect(gap.at(-1)).toMatchObject({ stream: 'staff', count: 0 });
    expect(r.gaps.staff).toEqual([]);
  });
  it('reports about zero lag for a row that just became eligible, and a large one for a stuck export', async () => {
    const lag = async (): Promise<number> => {
      events.length = 0;
      await runAuditExport({ data, sink, log });
      const e = events.find((x) => x.event === 'audit.export.lag' && x.stream === 'audit');
      return Number(e?.ageSeconds);
    };
    // A row left unexported for two hours is what the alarm exists for.
    await q(
      `INSERT INTO audit_events (user_id, actor, action, target_type, target_id, created_at)
       VALUES ($1::uuid, $2, 'test.stuck', 'user', $1::text, now() - interval '2 hours')`,
      [alice, `user:${alice}`],
    );
    expect(await lag()).toBeGreaterThan(AUDIT_EXPORT_LAG_ALARM_SECONDS);
    // One minute past the 15 minute window: the healthy case. It must stay far under the alarm.
    await q(
      `INSERT INTO audit_events (user_id, actor, action, target_type, target_id, created_at)
       VALUES ($1::uuid, $2, 'test.healthy', 'user', $1::text, now() - interval '16 minutes')`,
      [alice, `user:${alice}`],
    );
    const healthy = await lag();
    expect(healthy).toBeGreaterThanOrEqual(0);
    expect(healthy).toBeLessThan(AUDIT_EXPORT_LAG_ALARM_SECONDS / 2);
  });
});
