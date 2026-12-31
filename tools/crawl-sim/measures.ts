/**
 * T-832: what a rehearsal measures at the end of each simulated day. Every number that judges the
 * crawler is worked out against the world's own truth: what the sites listed, when they first
 * showed and took down each posting, when they last answered each board, and what arrived at each
 * host. The crawler's own counters are printed beside them, never used as proof.
 */
import {
  loadTruth,
  readBoards,
  readClosing,
  readCoverage,
  readSearchableDelay,
  readTables,
  readTotals,
} from './database.js';
import {
  scaledBudget,
  SEARCHABLE_TARGET_MS,
  START_MS,
  type DayRecord,
  type FreshnessRow,
  type HostRow,
  type ProcessingTotals,
} from './record.js';
import { hostClass } from '../../packages/sources/src/index.js';
import type { Stage } from './rehearsal.js';

async function freshness(stage: Stage, nowMs: number): Promise<FreshnessRow[]> {
  const rows = new Map<string, { boards: number; fresh: number; paused: number; dead: number }>();
  for (const b of await readBoards(stage.tdb.pool, nowMs)) {
    if (b.retired) continue;
    const row = rows.get(b.ats) ?? { boards: 0, fresh: 0, paused: 0, dead: 0 };
    const site = stage.world.board(b.ats, b.slug);
    const served = site?.lastServedMs ?? null;
    row.boards += 1;
    if (site?.dead === true) row.dead += 1;
    if (b.paused) row.paused += 1;
    if (served !== null && served >= nowMs - 2 * b.intervalS * 1000) row.fresh += 1;
    rows.set(b.ats, row);
  }
  return [...rows].map(([ats, r]) => ({ ats, ...r })).sort((a, b) => a.ats.localeCompare(b.ats));
}

function hosts(stage: Stage): HostRow[] {
  const out: HostRow[] = [];
  let own: HostRow | undefined;
  for (const c of stage.net.counts()) {
    const b = scaledBudget(c.host, stage.scale);
    const row = { ...c, perWindow: b.perWindow, perHour: b.perHour };
    // The hiring systems' API hosts one by one; every employer's own host in one row.
    if (hostClass(c.host) === 'ats_api') out.push(row);
    else
      own = {
        host: `employers' own hosts (busiest single host)`,
        requests: (own?.requests ?? 0) + c.requests,
        peakWindow: Math.max(own?.peakWindow ?? 0, c.peakWindow),
        perWindow: b.perWindow,
        peakHour: Math.max(own?.peakHour ?? 0, c.peakHour),
        perHour: b.perHour,
      };
  }
  out.sort((a, b) => a.host.localeCompare(b.host));
  return own === undefined ? out : [...out, own];
}

export async function measure(
  stage: Stage,
  at: { readonly day: number; readonly totals: ProcessingTotals; readonly began: number },
): Promise<DayRecord> {
  const { pool } = stage.tdb;
  const nowMs = stage.sim.nowMs;
  await loadTruth(pool, stage.world, nowMs, (index) => {
    const board = stage.world.boards[index];
    return board !== undefined && stage.net.barred(board);
  });
  return {
    day: at.day,
    realSeconds: Math.round((Date.now() - at.began) / 1000),
    listed: stage.world.listedCount(),
    coverage: await readCoverage(pool),
    freshness: await freshness(stage, nowMs),
    hosts: hosts(stage),
    totals: await readTotals(pool),
    searchable: await readSearchableDelay(pool, {
      startMs: START_MS,
      nowMs,
      targetMs: SEARCHABLE_TARGET_MS,
    }),
    closing: await readClosing(pool, nowMs),
    tables: await readTables(pool),
    requests: { ...stage.net.asked, all: stage.net.requests },
    faults: { ...stage.net.faults },
    outcomes: Object.fromEntries(stage.outcomes),
    processing: { ...at.totals },
  };
}
