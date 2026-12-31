/**
 * T-832: the targets a rehearsal is judged by (doc 19 section 3) and the verdict on a record.
 * A gate fails the run. A watch is printed with its target and fails nothing yet; each says which
 * item makes it a gate.
 */
import { FULL_BOARDS, type DayRecord, type RunRecord } from './record.js';

export const TARGETS = {
  /** Open jobs held after the first day, at full size. */
  firstLoadJobs: 300_000,
  /** Postings stored against postings listed after the first day. */
  firstLoadShare: 0.95,
  /** Postings stored and searchable against postings listed at the end, per hiring system. */
  coverage: 0.95,
  /** Boards answered in full within twice their cadence. */
  freshness: 0.95,
  /** Median minutes from a board's answer to a new posting being searchable. */
  searchableMinutes: 120,
  /** Share of taken-down postings closed within 36 hours (T-828 D3, measure 4). */
  closedWithin36h: 0.95,
  /** Share closed within 60 hours, on boards the crawler was free to read (W2's ruling on #896). */
  closedWithin60h: 0.95,
  /** Real hours of processing the first load may cost at full size. */
  processingHours: 2,
} as const;

export interface Verdict {
  readonly name: string;
  readonly target: string;
  readonly value: string;
  readonly pass: boolean;
  /** False for a watch: printed, never failing. */
  readonly gate: boolean;
}

const pct = (n: number): string => `${(Math.round(n * 1000) / 10).toFixed(1)}%`;
const sum = <T>(rows: readonly T[], of: (row: T) => number): number =>
  rows.reduce((n, r) => n + of(r), 0);

function firstLoad(record: RunRecord, day1: DayRecord): Verdict {
  const stored = sum(day1.coverage, (c) => c.stored);
  const listed = sum(day1.coverage, (c) => c.listed);
  const need = Math.round((TARGETS.firstLoadJobs * record.boards) / FULL_BOARDS);
  const share = listed === 0 ? 0 : stored / listed;
  return {
    name: 'First load: open jobs stored after 24 hours',
    target: `${need.toLocaleString('en-US')} or more, and ${pct(TARGETS.firstLoadShare)} of what the sites list`,
    value: `${stored.toLocaleString('en-US')} (${pct(share)} of ${listed.toLocaleString('en-US')})`,
    pass: stored >= need && share >= TARGETS.firstLoadShare,
    gate: true,
  };
}

function coverage(last: DayRecord): Verdict {
  const worst = [...last.coverage]
    .filter((c) => c.listed > 0)
    .sort((a, b) => a.searchable / a.listed - b.searchable / b.listed)[0];
  const share = worst === undefined ? 0 : worst.searchable / worst.listed;
  return {
    name: 'Coverage: listed postings stored and searchable, worst hiring system',
    target: pct(TARGETS.coverage),
    value: worst === undefined ? 'nothing listed' : `${pct(share)} (${worst.ats})`,
    pass: share >= TARGETS.coverage,
    gate: true,
  };
}

function freshness(last: DayRecord): Verdict {
  const boards = sum(last.freshness, (f) => f.boards);
  const share = boards === 0 ? 0 : sum(last.freshness, (f) => f.fresh) / boards;
  return {
    name: 'Freshness: boards answered within twice their cadence',
    target: pct(TARGETS.freshness),
    value: `${pct(share)} of ${boards.toLocaleString('en-US')}`,
    pass: share >= TARGETS.freshness,
    gate: true,
  };
}

function budget(last: DayRecord): Verdict {
  const over = last.hosts.filter((h) => h.peakWindow > h.perWindow || h.peakHour > h.perHour);
  return {
    name: 'Budget: requests over a host budget, counted by the hosts',
    target: 'none',
    value: over.length === 0 ? 'none' : over.map((h) => h.host).join(', '),
    pass: over.length === 0,
    gate: true,
  };
}

function searchable(last: DayRecord): Verdict {
  const d = last.searchable.fresh;
  const late = d.count + d.late === 0 ? 0 : d.late / (d.count + d.late);
  return {
    name: 'New posting to searchable, median after its board was read',
    target: `${String(TARGETS.searchableMinutes)} minutes, and under half still waiting`,
    value:
      d.medianMinutes === null
        ? 'no new posting'
        : `${String(d.medianMinutes)} minutes (${pct(late)} waiting longer)`,
    pass: d.medianMinutes !== null && d.medianMinutes <= TARGETS.searchableMinutes && late < 0.5,
    gate: true,
  };
}

function closing(last: DayRecord): Verdict {
  const c = last.closing;
  const share = c.removed === 0 ? 0 : c.within36h / c.removed;
  return {
    name: 'Removed posting to closed within 36 hours',
    target: `${pct(TARGETS.closedWithin36h)} (a watch until T-828 part 2 shortens the second look)`,
    value:
      c.removed === 0
        ? 'none old enough to judge'
        : `${pct(share)} of ${c.removed.toLocaleString('en-US')} (median ${String(c.medianHours)} h)`,
    pass: c.removed === 0 || share >= TARGETS.closedWithin36h,
    gate: false,
  };
}

/** A run of this many days has removals over 60 hours old: judging none of them is a broken measure. */
export const CLOSING_JUDGED_FROM_DAYS = 4;

function closed60(last: DayRecord, days: number): Verdict {
  const c = last.closing;
  const share = c.judged60h === 0 ? 0 : c.within60h / c.judged60h;
  const mustJudge = days >= CLOSING_JUDGED_FROM_DAYS;
  const none = mustJudge
    ? `none judged in a run of ${String(days)} days: the measure is broken`
    : 'none old enough to judge';
  return {
    name: 'Removed posting to closed within 60 hours, on boards free to be read',
    target: `${pct(TARGETS.closedWithin60h)} (T-828 part 2 makes it 36 hours)`,
    value: c.judged60h === 0 ? none : `${pct(share)} of ${c.judged60h.toLocaleString('en-US')}`,
    pass: c.judged60h === 0 ? !mustJudge : share >= TARGETS.closedWithin60h,
    gate: true,
  };
}

function processing(record: RunRecord, last: DayRecord): Verdict {
  const hours = last.processing.realMsFirstDay / 3_600_000;
  const limit = (TARGETS.processingHours * record.boards) / FULL_BOARDS;
  return {
    name: 'Processing the first load: real time of the steps after the crawl',
    target: `${limit.toFixed(2)} hours, with no model call`,
    value: `${hours.toFixed(2)} hours`,
    pass: hours <= limit,
    gate: true,
  };
}

function finished(record: RunRecord): Verdict {
  const s = record.stalled;
  return {
    name: 'The run came to its end',
    target: 'inside its real time',
    value:
      s === null
        ? 'yes'
        : `no: stopped after ${String(s.realMinutes)} real minutes at simulated hour ${String(s.simulatedHour)}`,
    pass: s === null,
    gate: true,
  };
}

/** The verdicts on a record, gates first. A run of one day has no upkeep to judge. */
export function judge(record: RunRecord): Verdict[] {
  const day1 = record.days[0];
  const last = record.days.at(-1);
  if (day1 === undefined || last === undefined) return [];
  const upkeep =
    record.days.length > 1
      ? [searchable(last), closed60(last, record.days.length), closing(last)]
      : [];
  return [
    finished(record),
    firstLoad(record, day1),
    coverage(last),
    freshness(last),
    budget(last),
    processing(record, last),
    ...upkeep,
  ];
}

export const failed = (verdicts: readonly Verdict[]): Verdict[] =>
  verdicts.filter((v) => v.gate && !v.pass);
