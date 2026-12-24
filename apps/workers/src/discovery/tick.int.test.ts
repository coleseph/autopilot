/**
 * T-301 end to end on real Postgres: one discovery tick claims a board, fetches it
 * through the SSRF-safe stack (fake transport), stores jobs with terms flags (AC 3)
 * and records the board's ETag; the next tick sends it and stores nothing new.
 */
import { Readable } from 'node:stream';
import { GreenhouseJobSchema, greenhouseApiToSchema } from '@autopilot/ats-adapters';
import type { FormSchema } from '@autopilot/ats-core';
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import {
  ConnectorRegistry,
  createDiscoveryRuntime,
  type SourceConnector,
  type Transport,
} from '@autopilot/sources';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { runDiscovery } from './tick.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const connector: SourceConnector = {
  ats: 'fixture',
  mode: 'api',
  source: {
    key: 'fixture_ats',
    name: 'Fixture ATS',
    licenceNote: 'Synthetic test source.',
    terms: {
      v: 1,
      source: 'fixture_ats',
      access: 'public_api',
      automatedApply: 'allowed',
      attributionRequired: false,
      rawRetentionDays: 90,
      reviewedAt: '2026-12-19',
    },
  },
  async list(board, client, signal) {
    const res = await client.fetch(
      {
        url: `https://board.fixture-ats.test/api/${board.slug}/jobs`,
        ...(board.etag === null ? {} : { etag: board.etag }),
      },
      signal,
    );
    if (res.notModified) return { notModified: true, postings: [] };
    const jobs = JSON.parse(res.body.toString()) as { id: string; title: string }[];
    return {
      notModified: false,
      postings: jobs.map((j) => ({
        externalId: j.id,
        url: `https://board.fixture-ats.test/${board.slug}/jobs/${j.id}`,
        payload: j,
      })),
      ...(res.etag === undefined ? {} : { etag: res.etag }),
    };
  },
  normalize(p) {
    const j = p.payload as { id: string; title: string };
    return { externalId: j.id, canonicalUrl: p.url, title: j.title };
  },
};

const transport: Transport = (req) =>
  Promise.resolve(
    req.headers['if-none-match'] === '"r1"'
      ? { status: 304, headers: { etag: '"r1"' }, body: Readable.from([]) }
      : {
          status: 200,
          headers: { etag: '"r1"' },
          body: Readable.from([
            Buffer.from(JSON.stringify([{ id: '7', title: 'Platform Engineer' }])),
          ]),
        },
  );

describe.skipIf(DATABASE_URL === undefined)('discovery tick (T-301)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    await tdb.pool.query("INSERT INTO company_boards (ats, slug) VALUES ('fixture', 'acme')");
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('stores jobs with terms flags, then honours the ETag', async () => {
    const runtime = createDiscoveryRuntime({
      userAgent: 'AutopilotBot/0.1 (+https://autopilot.example/bot)',
      transport,
      resolve: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
    });
    const registry = new ConnectorRegistry([connector]);
    const first = await runDiscovery(data, registry, runtime);
    expect(first).toMatchObject({ boards: 1, ok: 1, jobs: 1 });
    const jobs = await tdb.pool.query<{ title: string; source: string }>(
      "SELECT title, terms_flags->>'source' AS source FROM jobs",
    );
    expect(jobs.rows).toEqual([{ title: 'Platform Engineer', source: 'fixture_ats' }]);
    const board = await tdb.pool.query<{ etag: string; health: string }>(
      'SELECT etag, health FROM company_boards',
    );
    expect(board.rows[0]).toEqual({ etag: '"r1"', health: 'ok' });

    await tdb.pool.query('UPDATE company_boards SET last_checked_at = NULL, due_at = NULL');
    const second = await runDiscovery(data, registry, runtime);
    expect(second).toMatchObject({ boards: 1, notModified: 1, jobs: 0 });
    // T-714 §3.2: an unchanged board is checked 1.5 times less often, at a jittered due time.
    const cadence = await tdb.pool.query<{ refresh_interval_s: number; due: boolean }>(
      `SELECT refresh_interval_s,
              due_at BETWEEN now() + interval '80 minutes' AND now() + interval '100 minutes' AS due
         FROM company_boards`,
    );
    expect(cadence.rows[0]).toEqual({ refresh_interval_s: 5400, due: true });
  });
  it('closes jobs only after two complete listings without them, and never on an empty refresh (T-307, T-706)', async () => {
    const make = (
      list: { id: string; title: string }[],
    ): ReturnType<typeof createDiscoveryRuntime> =>
      createDiscoveryRuntime({
        userAgent: 'AutopilotBot/0.1 (+https://autopilot.example/bot)',
        transport: () =>
          Promise.resolve({
            status: 200,
            headers: { etag: `"c${String(list.length)}${list[0]?.id ?? 'x'}"` },
            body: Readable.from([Buffer.from(JSON.stringify(list))]),
          }),
        resolve: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
      });
    const registry = new ConnectorRegistry([connector]);
    const open = async (): Promise<string[]> =>
      (
        await tdb.pool.query<{ title: string }>(
          'SELECT title FROM jobs WHERE closed_at IS NULL ORDER BY title',
        )
      ).rows.map((r) => r.title);
    const rerun = async (list: { id: string; title: string }[]): Promise<void> => {
      await tdb.pool.query(
        'UPDATE company_boards SET last_checked_at = NULL, due_at = NULL, etag = NULL',
      );
      await runDiscovery(data, registry, make(list));
    };

    await rerun([
      { id: '7', title: 'Platform Engineer' },
      { id: '8', title: 'Data Engineer' },
    ]);
    expect(await open()).toEqual(['Data Engineer', 'Platform Engineer']);
    // T-706: one absence never closes; a second, six hours later, does.
    await rerun([{ id: '7', title: 'Platform Engineer' }]);
    expect(await open()).toEqual(['Data Engineer', 'Platform Engineer']);
    await tdb.pool.query(
      "UPDATE jobs SET first_missing_at = first_missing_at - interval '7 hours' WHERE first_missing_at IS NOT NULL",
    );
    await rerun([{ id: '7', title: 'Platform Engineer' }]);
    expect(await open()).toEqual(['Platform Engineer']);
    await rerun([]);
    expect(await open()).toEqual(['Platform Engineer']);
  });

  it('stores the form schema a posting detail carries and links the job to it (T-408, found by T-728)', async () => {
    // Without a stored schema, answer prep skips (no_schema) and the extension's fill session
    // answers 409 for every discovered job.
    // A Greenhouse detail body as the Job Board API serves it (questions=true).
    const detail = {
      id: 7,
      title: 'Platform Engineer',
      questions: [
        {
          label: 'Email',
          required: true,
          fields: [{ name: 'email', type: 'input_text', values: [] }],
        },
      ],
    };
    const schema = greenhouseApiToSchema(GreenhouseJobSchema.parse(detail));
    expect(schema.fields.map((f) => f.key)).toEqual(['email']);
    const withForm: SourceConnector = {
      ...connector,
      ats: 'withform',
      source: {
        ...connector.source,
        key: 'withform_ats',
        terms: { ...connector.source.terms, source: 'withform_ats' },
      },
      formDetail: () => ({ ats: 'greenhouse', json: detail }),
    };
    await tdb.pool.query("INSERT INTO company_boards (ats, slug) VALUES ('withform', 'formco')");
    const runtime = createDiscoveryRuntime({
      userAgent: 'AutopilotBot/0.1 (+https://autopilot.example/bot)',
      transport,
      resolve: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
    });
    const registry = new ConnectorRegistry([withForm]);
    for (let i = 0; i < 2; i += 1) {
      // The second run lists the same posting again: the schema row is reused, not duplicated.
      await tdb.pool.query(
        "UPDATE company_boards SET last_checked_at = NULL, due_at = NULL, etag = NULL, listing_hash = NULL WHERE slug = 'formco'",
      );
      expect(await runDiscovery(data, registry, runtime)).toMatchObject({ ok: 1, jobs: 1 });
    }
    const rows = await tdb.pool.query<{ ats: string; source: string; schema: FormSchema }>(
      `SELECT fs.ats, fs.source, fs.schema
         FROM jobs j
         JOIN company_boards b ON b.id = j.board_id
         JOIN form_schemas fs ON fs.id = j.form_schema_id
        WHERE b.slug = 'formco'`,
    );
    expect(rows.rows).toEqual([{ ats: 'greenhouse', source: 'api', schema }]);
    const count = await tdb.pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM form_schemas WHERE ats = 'greenhouse'",
    );
    expect(count.rows[0]?.n).toBe(1);
  });
});
