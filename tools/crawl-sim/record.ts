/**
 * T-832: the record a rehearsal leaves, and the sizes and limits it is read against. No code here
 * touches a database, so the gates can be tested on records alone.
 */
import { budgetFor, hostClass, type HostBudget } from '../../packages/sources/src/index.js';
import type { Closing, CoverageRow, Duration, TableRow, Totals } from './database.js';
import { HOUR_MS } from './world.js';

export const START_MS = Date.parse('2027-01-05T10:00:00.000Z');
/** The size the targets of doc 19 are written for. */
export const FULL_BOARDS = 10_000;

/** Doc 19 section 3: a new posting is searchable two hours after its board was read. */
export const SEARCHABLE_TARGET_MS = 2 * HOUR_MS;

/**
 * The shared budget at this size: the same two requests a second, and as much less in an hour as
 * there are fewer boards. So at every size a first load meets the hourly limit, as it does at full
 * size, and the ratio of work to budget is the same.
 */
export function scaledBudget(host: string, scale: number): HostBudget {
  const b = budgetFor(host);
  if (scale >= 1 || hostClass(host) !== 'ats_api') return b;
  return { ...b, perHour: Math.max(b.perWindow, Math.round(b.perHour * scale)) };
}

export interface ProcessingTotals {
  rulesRead: number;
  rolesGiven: number;
  setAside: number;
  /** Real time the steps after the crawl took, in all and during the first simulated day. */
  realMs: number;
  realMsFirstDay: number;
}

export interface FreshnessRow {
  readonly ats: string;
  /** Boards the crawler still reads: not retired. */
  readonly boards: number;
  /** Answered in full within twice their cadence. */
  readonly fresh: number;
  readonly paused: number;
  /** Boards whose address is gone for the whole run. */
  readonly dead: number;
}

export interface HostRow {
  readonly host: string;
  readonly requests: number;
  readonly peakWindow: number;
  readonly perWindow: number;
  readonly peakHour: number;
  readonly perHour: number;
}

export interface DayRecord {
  readonly day: number;
  readonly realSeconds: number;
  /** Postings the live sites list at the end of the day. */
  readonly listed: number;
  readonly coverage: readonly CoverageRow[];
  readonly freshness: readonly FreshnessRow[];
  /** The API hosts one by one; the employers' own hosts (Recruitee) as one row with their peaks. */
  readonly hosts: readonly HostRow[];
  readonly totals: Totals;
  readonly searchable: { readonly fresh: Duration; readonly firstLoad: Duration };
  readonly closing: Closing;
  readonly tables: readonly TableRow[];
  readonly requests: Readonly<Record<string, number>>;
  readonly faults: Readonly<Record<string, number>>;
  readonly outcomes: Readonly<Record<string, number>>;
  readonly processing: ProcessingTotals;
}

export interface RunRecord {
  readonly boards: number;
  readonly scale: number;
  readonly seed: number;
  readonly fault: string | null;
  readonly days: readonly DayRecord[];
  /**
   * Set when the run was stopped because its real time ran out (`maxRealMs`), which is what a
   * loop that spins without letting the simulated clock move ends in. The last day is what was
   * true at that moment.
   */
  readonly stalled: { readonly simulatedHour: number; readonly realMinutes: number } | null;
  /** Functions that read the real clock and were called (database-clock.ts), with their calls. */
  readonly realClockCalls: readonly { readonly name: string; readonly calls: number }[];
}
