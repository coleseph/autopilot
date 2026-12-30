/**
 * The rig of the T-821 list-first tests: a fake Greenhouse (list and detail calls, counted), one
 * board on it, and the refresh and detail step run against real Postgres with the real connector.
 */
import { Readable } from 'node:stream';
import { postingFormState, type DataAccess } from '@autopilot/db';
import {
  ConnectorRegistry,
  createDiscoveryRuntime,
  greenhouseConnector,
  type Transport,
} from '@autopilot/sources';
import type { DetailStepOptions } from './detail-step.js';
import { runDiscovery, sys } from './tick.js';

export interface Posting {
  title: string;
  updated: string;
  /** Yearly pay in whole dollars, as the detail serves it. */
  pay: number;
  /** The list entry's location; several places come as one string. Default: one place. */
  location?: string;
  /** What the detail call answers instead of the posting. */
  detail?:
    | 'gone'
    | 'gone_410'
    | 'broken'
    | 'challenge'
    | 'down'
    /** Answers 422 every time: this posting's own fault. */
    | 'refused_422'
    /** A valid answer whose form the adapter cannot convert (a question label over the limit). */
    | 'form_too_long'
    | undefined;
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
            location: { name: p.location ?? 'Remote - US' },
          })),
        }),
      );
    }
    const id = Number(path.split('/').at(-1));
    const p = postings.get(id);
    calls.detail.push(id);
    if (p === undefined || p.detail === 'gone') return Promise.resolve(json({}, 404));
    if (p.detail === 'gone_410') return Promise.resolve(json({}, 410));
    if (p.detail === 'refused_422') return Promise.resolve(json({}, 422));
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
          {
            label: p.detail === 'form_too_long' ? 'Why us? '.repeat(200) : 'Email',
            required: true,
            fields: [{ name: 'email', type: 'input_text' }],
          },
        ],
        pay_input_ranges: [
          { min_cents: p.pay * 100, max_cents: (p.pay + 20_000) * 100, currency_type: 'USD' },
        ],
      }),
    );
  };
  return { transport, calls };
}

/** The test file's own query on its throwaway database: SQL is run there, not here. */
type Query = (text: string, args?: unknown[]) => Promise<{ rows: unknown[] }>;
interface Env {
  readonly q: Query;
  readonly data: () => DataAccess;
}
interface JobRow {
  external_id: string;
  title: string;
  pay_min: string | null;
  version: number;
  content_hash: string;
  has_form: boolean;
  description_text: string | null;
}
interface QueueRow {
  external_id: string;
  reason: string;
  state: string;
  leased: boolean;
}

/** What one board has stored and queued; posting ids are shown without the board's range. */
function boardReaders(env: Env, q: Query, boardId: string, id: (n: number) => number) {
  const failures = () =>
    q(
      `SELECT (j.external_id::int % 1000)::text AS external_id, dq.transit_failures
         FROM posting_detail_queue dq JOIN jobs j ON j.id = dq.job_id
        WHERE dq.board_id = $1 AND dq.transit_failures > 0 ORDER BY j.external_id::int`,
      [boardId],
    ).then((r) => r.rows as { external_id: string; transit_failures: number }[]);
  const jobs = () =>
    q(
      `SELECT (external_id::int % 1000)::text AS external_id, title, pay_min, version, content_hash, description_text,
              form_schema_id IS NOT NULL AS has_form
         FROM jobs WHERE board_id = $1 ORDER BY external_id::int`,
      [boardId],
    ).then((r) => r.rows as JobRow[]);
  const queue = () =>
    q(
      `SELECT (j.external_id::int % 1000)::text AS external_id, dq.reason, dq.state, dq.leased_by IS NOT NULL AS leased
         FROM posting_detail_queue dq JOIN jobs j ON j.id = dq.job_id
        WHERE dq.board_id = $1 ORDER BY j.external_id::int`,
      [boardId],
    ).then((r) => r.rows as QueueRow[]);
  const formState = async (n: string) => {
    const job = await q('SELECT id FROM jobs WHERE board_id = $1 AND external_id = $2', [
      boardId,
      String(id(Number(n))),
    ]);
    const [row] = job.rows as { id: string }[];
    return sys(env.data(), 'test', (tx) => postingFormState(tx, row?.id ?? ''));
  };
  return { failures, jobs, queue, formState };
}

/** One board on its own fake server, with posting ids from `base + 1`. */
async function boardRig(env: Env, q: Query, base: number, slug: string, count: number) {
  const registry = new ConnectorRegistry([greenhouseConnector]);
  const postings = new Map<number, Posting>();
  const id = (n: number): number => base + n;
  for (let n = 1; n <= count; n += 1)
    postings.set(id(n), {
      title: `Engineer ${String(n)}`,
      updated: '2026-12-01T00:00:00Z',
      pay: 100_000,
    });
  const s = server(slug, postings);
  const runtime = createDiscoveryRuntime({
    userAgent: 'AutopilotBot/0.1 (+https://autopilot.example/bot)',
    transport: s.transport,
    resolve: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
    hostPolicy: { maxConcurrent: 4, minIntervalMs: 0 },
  });
  const board = await q(
    "INSERT INTO company_boards (ats, slug) VALUES ('greenhouse', $1) RETURNING id",
    [slug],
  );
  const boardId = (board.rows as { id: string }[])[0]?.id ?? '';
  const refresh = async () => {
    await q(
      'UPDATE company_boards SET last_checked_at = NULL, due_at = NULL, etag = NULL WHERE id = $1',
      [boardId],
    );
    return runDiscovery(env.data(), registry, runtime);
  };
  /** The detail step's clock runs ahead of the wall clock by this much. */
  const clock = { aheadMs: 0 };
  const step = (worker = 'w1'): DetailStepOptions => ({
    data: env.data(),
    registry,
    runtime,
    lane: 'ats_feed',
    worker,
    leaseSeconds: 120,
    limit: 10,
    now: () => new Date(Date.now() + clock.aheadMs),
    timers: {
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (h) => {
        clearTimeout(h as NodeJS.Timeout);
      },
    },
  });
  return {
    posting: (n: number) => postings.get(id(n)),
    postings,
    calls: s.calls,
    boardId,
    refresh,
    step,
    clock,
    ...boardReaders(env, q, boardId, id),
  };
}

/** Boards of one test file: every board gets its own range of posting ids. */
export function listFirstRigs(env: Env) {
  let rigs = 0;
  const { q } = env;
  // Posting ids are unique per hiring system, so every board of this file gets its own range.
  const rig = (slug: string, count: number) => boardRig(env, q, (rigs += 1) * 1000, slug, count);
  return { rig };
}
