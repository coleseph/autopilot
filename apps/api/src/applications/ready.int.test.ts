/**
 * T-732 part 1b on real Postgres: the ready list holds an approved One-tap application whose
 * approval still covers its inputs, oldest approval first. It drops the application on
 * mark_submitted_manually, withdraw, skip, raise_needs_you and a stale approval (the same check
 * as `approvalIsCurrent`, which the extension's fill uses). Manual and Auto never appear, nor does
 * another user's application. `applyUrl` is only an https posting one of the adapters knows.
 */
import { randomUUID } from 'node:crypto';
import type { AtsAdapter } from '@autopilot/ats-core';
import {
  applyTransition,
  approvalIsCurrent,
  createDataAccess,
  type DataAccess,
} from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  insertTestSnapshot,
  type TestDatabase,
} from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApplicationsService } from './service';

const TERMS = JSON.stringify({
  v: 1,
  source: 'test',
  access: 'public_api',
  automatedApply: 'allowed',
  attributionRequired: false,
  rawRetentionDays: 90,
  reviewedAt: '2026-12-19',
});

type Event = Parameters<typeof applyTransition>[1]['event'];

/** A minimal adapter that recognises https://boards.example-ats.test/<board>/jobs/<id>. */
const fakeAdapter: Pick<AtsAdapter, 'detect'> = {
  detect: (url) => {
    const m = /^\/([a-z0-9-]+)\/jobs\/(\d+)$/.exec(url.pathname);
    if (url.hostname !== 'boards.example-ats.test' || m === null) return null;
    return {
      ats: 'greenhouse',
      board: m[1] ?? '',
      jobId: m[2] ?? '',
      apiBase: 'https://api.example-ats.test',
      applyUrl: `https://boards.example-ats.test/${m[1] ?? ''}/jobs/${m[2] ?? ''}`,
    };
  },
};
/** Events only the user may take. */
const USER_EVENTS = new Set<Event>(['approve', 'skip', 'mark_submitted_manually', 'withdraw']);

describe.skipIf(DATABASE_URL === undefined)('T-732 ready list', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const A = randomUUID();
  const B = randomUUID();
  const svc = createApplicationsService({ adapters: [fakeAdapter], allowFixtureHosts: false });
  let goodJob = '';
  let badJob = '';
  let n = 0;

  const one = async (text: string, values: unknown[] = []): Promise<string> =>
    (await tdb.pool.query<{ id: string }>(text, values)).rows[0]?.id ?? '';

  const run = (user: string, id: string, event: Event, extra: object = {}) =>
    data.withUserTx(user, (tx) =>
      applyTransition(tx, {
        applicationId: id,
        event,
        actor: USER_EVENTS.has(event) ? `user:${user}` : 'system',
        trace: { traceId: null },
        ...extra,
      }),
    );

  /** An application walked to its lane's review state, then approved when it is One-tap. */
  const make = async (
    user: string,
    lane: 'one_tap' | 'manual' | 'auto',
    job = goodJob,
    approve = true,
  ): Promise<string> => {
    n++;
    const id = await one(
      `INSERT INTO applications (user_id, job_id, state, lane, ats)
       VALUES ($1,$2,'queued',$3,'greenhouse') RETURNING id`,
      [user, job, lane],
    );
    for (const e of ['start_draft', 'draft_ready', 'route_to_lane'] as const)
      await run(user, id, e);
    if (lane === 'one_tap' && approve) await run(user, id, 'approve');
    // Distinct approval times so the order is defined.
    await tdb.pool.query(
      "UPDATE applications SET state_changed_at = '2026-12-01T00:00:00Z'::timestamptz + make_interval(mins => $2) WHERE id = $1",
      [id, n],
    );
    return id;
  };

  const ready = async (user = A) =>
    (await data.withUserTx(user, (tx) => svc.ready(tx, user))).items.map((i) => i.applicationId);
  const listReady = async (user = A) =>
    new Map(
      (await data.withUserTx(user, (tx) => svc.list(tx, user, {}))).items.map((i) => [
        i.id,
        i.ready,
      ]),
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = createDataAccess({
      connectionString: new URL(`/${tdb.name}`, DATABASE_URL).href,
      max: 4,
    });
    for (const [id, k] of [
      [A, 'a'],
      [B, 'b'],
    ] as const) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1,$2,$3)', [
        id,
        `w_${k}${id.slice(0, 4)}`,
        `${k}@example.test`,
      ]);
    }
    const company = await one("INSERT INTO companies (name) VALUES ('Example Co') RETURNING id");
    goodJob = await one(
      "INSERT INTO jobs (title, company_id, terms_flags, content_hash, canonical_url) VALUES ('Backend Engineer',$1,$2::jsonb,'r1','https://boards.example-ats.test/acme/jobs/42') RETURNING id",
      [company, TERMS],
    );
    badJob = await one(
      "INSERT INTO jobs (title, company_id, terms_flags, content_hash, canonical_url) VALUES ('Data Engineer',$1,$2::jsonb,'r2','https://evil.example.test/acme/jobs/42') RETURNING id",
      [company, TERMS],
    );
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('lists approved One-tap applications oldest first, with the checked posting link', async () => {
    const first = await make(A, 'one_tap');
    const second = await make(A, 'one_tap', badJob);
    const ids = await ready();
    expect(ids.indexOf(first)).toBeLessThan(ids.indexOf(second));
    const items = (await data.withUserTx(A, (tx) => svc.ready(tx, A))).items;
    const good = items.find((i) => i.applicationId === first);
    expect(good).toMatchObject({
      title: 'Backend Engineer',
      company: 'Example Co',
      ats: 'greenhouse',
      applyUrl: 'https://boards.example-ats.test/acme/jobs/42',
    });
    // A posting no adapter knows goes out without a link.
    expect(items.find((i) => i.applicationId === second)).toMatchObject({
      applyUrl: null,
      ats: null,
    });
    // The raw JSON holds titles, names, a URL and a date only.
    expect(Object.keys(good ?? {}).sort()).toEqual(
      ['applicationId', 'approvedAt', 'ats', 'applyUrl', 'company', 'title'].sort(),
    );
    const flags = await listReady();
    expect(flags.get(first)).toBe(true);
  });

  it('never lists Manual, Auto, unapproved or another user’s applications', async () => {
    const manual = await make(A, 'manual');
    const auto = await make(A, 'auto');
    const review = await make(A, 'one_tap', goodJob, false);
    const foreign = await make(B, 'one_tap');
    const ids = await ready();
    for (const id of [manual, auto, review, foreign]) expect(ids).not.toContain(id);
    expect(await ready(B)).toEqual([foreign]);
    const flags = await listReady();
    for (const id of [manual, auto, review]) expect(flags.get(id)).toBe(false);
    expect(flags.has(foreign)).toBe(false);
  });

  it.each([
    ['mark_submitted_manually', {}],
    ['withdraw', {}],
    ['skip', { reason: 'skip_not_a_fit' }],
    ['raise_needs_you', { reason: 'missing_answer' }],
  ] as const)('drops the application after %s', async (event, extra) => {
    const id = await make(A, 'one_tap');
    expect(await ready()).toContain(id);
    if (event === 'mark_submitted_manually') await insertTestSnapshot(tdb.pool, A, id);
    await run(A, id, event, extra);
    expect(await ready()).not.toContain(id);
    expect((await listReady()).get(id)).toBe(false);
  });

  it('drops a stale approval, agreeing with approvalIsCurrent', async () => {
    const id = await make(A, 'one_tap');
    expect(await data.withUserTx(A, (tx) => approvalIsCurrent(tx, id))).toBe(true);
    expect(await ready()).toContain(id);
    // A new resume file is a fill input, so the approval no longer covers what would be filled.
    await tdb.pool.query(
      "INSERT INTO files (user_id, purpose, object_key, sha256) VALUES ($1, 'resume', $2, $3)",
      [A, `u/${randomUUID()}`, 'a'.repeat(64)],
    );
    expect(await data.withUserTx(A, (tx) => approvalIsCurrent(tx, id))).toBe(false);
    expect(await ready()).not.toContain(id);
    expect((await listReady()).get(id)).toBe(false);
  });
});
