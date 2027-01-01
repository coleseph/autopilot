/**
 * Registry jobs for the workers app (T-304): directory seeding, board health passes and the
 * user-added-company store. Network work happens outside any transaction: claim, probe, record.
 */
import {
  backfillUserBoards,
  claimBoardsForHealthProbe,
  createDataAccess,
  LeaseLost,
  recordHealthProbe,
  releaseBoardLease,
  type BoardLease,
  type DataAccess,
  type ProbeOutcome,
  type Tx,
} from '@autopilot/db';
import { normalizeCompanyName } from '@autopilot/core';
import {
  boardCompanyName,
  boardFromUrl,
  DIRECTORY_ATTRIBUTION,
  MAX_DIRECTORY_BYTES,
  probeBoard,
  seedFromDirectory,
  type SeedSummary,
  type Fetcher,
} from '@autopilot/sources';

import { currentOrigin, withSystemTrace } from '@autopilot/observability';
import { randomUUID } from 'node:crypto';
function sys<T>(data: DataAccess, reason: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return data.withSystemTx({ scope: 'discovery', reason, trace: currentOrigin() }, fn);
}

export { dbRegistryStore } from './store.js';
import { dbRegistryStore } from './store.js';

/** T-950 §D3: the health pass leases each board it probes, so its result is written fenced. */
const HEALTH_WORKER = `health:${randomUUID()}`;
/** Long enough for a pass of 200 sequential probes (each bounded by the fetcher's timeout). */
const HEALTH_LEASE_SECONDS = 900;

/** A probe that records nothing (an unsupported connector) gives the lease back. */
async function freeLease(data: DataAccess, lease: BoardLease | undefined): Promise<void> {
  if (lease === undefined) return;
  await sys(data, 'release board lease', (tx) => releaseBoardLease(tx, lease));
}

export interface HealthPassSummary {
  readonly probed: number;
  readonly ok: number;
  readonly gone: number;
  readonly errors: number;
  readonly unsupported: number;
}

/**
 * Probes up to `limit` boards that discovery has not scheduled (never checked, failing or
 * unsupported) and records each result. The claim stamps last_checked_at, so concurrent workers
 * skip the same boards, and it leaves a board with a due time to discovery; retirement happens
 * inside recordHealthProbe.
 */
export async function runHealthPass(
  data: DataAccess,
  fetcher: Fetcher,
  limit = 200,
  signal?: AbortSignal,
): Promise<HealthPassSummary> {
  const due = await sys(data, 'claim boards for health probe', (tx) =>
    claimBoardsForHealthProbe(tx, limit, { worker: HEALTH_WORKER, seconds: HEALTH_LEASE_SECONDS }),
  );
  let ok = 0;
  let gone = 0;
  let errors = 0;
  let unsupported = 0;
  for (const board of due) {
    const outcome = await probeBoard(fetcher, board, signal);
    if (outcome.kind === 'unsupported') {
      unsupported += 1;
      await freeLease(data, board.lease);
      continue;
    }
    const record: ProbeOutcome = outcome.kind === 'error' ? { kind: 'error' } : outcome;
    if (outcome.kind === 'ok' || outcome.kind === 'not_modified') ok += 1;
    else if (outcome.kind === 'gone') gone += 1;
    else errors += 1;
    try {
      await sys(data, 'record board health', (tx) =>
        recordHealthProbe(tx, board.id, record, board.lease),
      );
    } catch (err) {
      // The lease was taken over while the board was probed: the new holder's record stands.
      if (!(err instanceof LeaseLost)) throw err;
    }
  }
  return { probed: due.length, ok, gone, errors, unsupported };
}

export interface DirectorySeedSummary extends SeedSummary {
  /** The credit the directory's licence asks for; printed with every run and shown with its data. */
  readonly attribution: string;
}

/**
 * The operator's directory import (T-951, `pnpm ops:seed-directory <file>`). It reads the CC BY
 * directory once and upserts its boards as `discovered_via = 'directory'`, so running it twice adds
 * nothing the second time (`created` is 0, every board counts as `existing`).
 */
export async function runDirectorySeed(
  data: DataAccess,
  text: string,
): Promise<DirectorySeedSummary> {
  if (Buffer.byteLength(text) > MAX_DIRECTORY_BYTES) throw new Error('directory file is too large');
  const summary = await seedFromDirectory(dbRegistryStore(data), text);
  return { ...summary, attribution: DIRECTORY_ATTRIBUTION };
}

/**
 * T-894 D8 (`pnpm ops:backfill-user-boards`): gives each user-added board a company named from the
 * board, moves its jobs, and records who added it. The filters of D3 hide an unconfirmed board from
 * everyone else, so run it once before they matter; running it again changes nothing.
 */
export function correctUserBoards(data: DataAccess): Promise<{ fixed: number; remaining: number }> {
  const nameOf = (b: { ats: string; slug: string }) => {
    const name = boardCompanyName({ slug: b.slug });
    return { name, normalized: normalizeCompanyName(name) };
  };
  const boardOfUrl = (url: string) => {
    const b = boardFromUrl(url);
    return b === undefined ? null : { ats: b.ats, slug: b.slug };
  };
  return sys(data, 'backfill user boards', (tx) => backfillUserBoards(tx, { nameOf, boardOfUrl }));
}

/** The body of `pnpm ops:backfill-user-boards`: opens the worker connection, runs, prints the counts. */
export async function backfillUserBoardsCommand(
  url: string | undefined,
  log: (line: string) => void,
): Promise<number> {
  if (url === undefined || url === '') {
    log('DATABASE_URL is required');
    return 2;
  }
  const data = createDataAccess({ connectionString: url, max: 1, userRole: 'autopilot_worker' });
  try {
    log(JSON.stringify(await withSystemTrace('ops_script', () => correctUserBoards(data))));
    return 0;
  } finally {
    await data.close();
  }
}

export * from './board-moves.js';
export * from './company-pages.js';
