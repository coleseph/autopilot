import { describe, expect, it } from 'vitest';
import { failed, judge, TARGETS } from './gates.js';
import type { DayRecord, RunRecord } from './record.js';
import { renderReport } from './report.js';

const SYSTEMS = ['ashby', 'greenhouse', 'lever', 'recruitee', 'smartrecruiters', 'workable'];

/** A day at full size on which every target is met. */
function goodDay(day: number, change: Partial<DayRecord> = {}): DayRecord {
  return {
    day,
    realSeconds: 1_800,
    listed: 360_000,
    coverage: SYSTEMS.map((ats) => ({ ats, listed: 60_000, stored: 59_500, searchable: 59_000 })),
    freshness: SYSTEMS.map((ats) => ({ ats, boards: 1_600, fresh: 1_580, paused: 0, dead: 10 })),
    hosts: [
      {
        host: 'boards-api.greenhouse.io',
        requests: 90_000,
        peakWindow: 2,
        perWindow: 2,
        peakHour: 6_000,
        perHour: 6_000,
      },
    ],
    totals: {
      openJobs: 357_000,
      closedJobs: 4_000,
      searchable: 354_000,
      roles: 340_000,
      detailsWaiting: 0,
      quarantined: 900,
      databaseBytes: 3_000_000_000,
    },
    searchable: {
      fresh: { count: 7_000, medianMinutes: 12, p95Minutes: 300, late: 600 },
      firstLoad: { count: 350_000, medianMinutes: 400, p95Minutes: 1_500, late: 200_000 },
    },
    closing: {
      removed: 5_000,
      closed: 5_000,
      within24h: 4_000,
      within36h: 4_600,
      judged60h: 3_000,
      within60h: 2_990,
      medianHours: 17,
    },
    tables: [
      {
        table: 'jobs',
        rows: 361_000,
        inserted: 361_000,
        updated: 900_000,
        deleted: 0,
        bytes: 2_000_000_000,
      },
    ],
    requests: { all: 500_000 },
    faults: {},
    outcomes: { ok: 200_000 },
    processing: {
      rulesRead: 360_000,
      rolesGiven: 360_000,
      setAside: 0,
      realMs: 3_000_000,
      realMsFirstDay: 2_400_000,
    },
    ...change,
  };
}

function run(last: Partial<DayRecord> = {}, first: Partial<DayRecord> = {}): RunRecord {
  return {
    boards: 10_000,
    scale: 1,
    seed: 832,
    fault: null,
    stalled: null,
    realClockCalls: [],
    days: [goodDay(1, first), goodDay(2), goodDay(3, last)],
  };
}

const HOST = goodDay(3).hosts[0] ?? {
  host: '',
  requests: 0,
  peakWindow: 0,
  perWindow: 0,
  peakHour: 0,
  perHour: 0,
};
const redNames = (record: RunRecord): string[] => failed(judge(record)).map((v) => v.name);

describe('T-832 the gates a rehearsal is judged by', () => {
  it('T-832 AC 2: a run that meets every target fails no gate', () => {
    expect(redNames(run())).toEqual([]);
  });

  it('T-832 AC 2: a hiring system under 95% stored and searchable fails the run and is named', () => {
    const coverage = goodDay(3).coverage.map((c) =>
      c.ats === 'greenhouse' ? { ...c, searchable: Math.floor(c.listed * 0.949) } : c,
    );
    const red = failed(judge(run({ coverage })));
    expect(red.map((v) => v.name)).toEqual([
      'Coverage: listed postings stored and searchable, worst hiring system',
    ]);
    expect(red[0]?.value).toContain('greenhouse');
  });

  it('T-832 AC 2: under 95% of boards read inside twice their cadence fails the run', () => {
    const freshness = goodDay(3).freshness.map((f) => ({ ...f, fresh: 1_500 }));
    expect(redNames(run({ freshness }))).toEqual([
      'Freshness: boards answered within twice their cadence',
    ]);
  });

  it('T-832 AC 2: one host one request over its budget fails the run and is named', () => {
    const hosts = [{ ...HOST, peakHour: 6_001 }];
    const red = failed(judge(run({ hosts })));
    expect(red.map((v) => v.value)).toEqual(['boards-api.greenhouse.io']);
    const window = [{ ...HOST, peakWindow: 3 }];
    expect(redNames(run({ hosts: window }))).toHaveLength(1);
  });

  it('fails the first load under 300,000 open jobs at full size, and scales the number with the boards', () => {
    const thin = goodDay(1).coverage.map((c) => ({ ...c, listed: 49_000, stored: 48_900 }));
    expect(redNames(run({}, { coverage: thin }))).toEqual([
      'First load: open jobs stored after 24 hours',
    ]);
    const small: RunRecord = { ...run({}, { coverage: thin }), boards: 9_000, scale: 0.9 };
    expect(redNames(small)).toEqual([]);
  });

  it('fails the first load when a twentieth of what the sites list is not stored', () => {
    const coverage = goodDay(1).coverage.map((c) => ({ ...c, stored: 56_000 }));
    expect(redNames(run({}, { coverage }))).toEqual([
      'First load: open jobs stored after 24 hours',
    ]);
  });

  it('fails when a new posting takes over two hours at the median, or when most still wait', () => {
    const name = 'New posting to searchable, median after its board was read';
    const slow = {
      ...goodDay(3).searchable,
      fresh: { count: 7_000, medianMinutes: 121, p95Minutes: 300, late: 0 },
    };
    expect(redNames(run({ searchable: slow }))).toEqual([name]);
    const waiting = {
      ...goodDay(3).searchable,
      fresh: { count: 100, medianMinutes: 5, p95Minutes: 9, late: 100 },
    };
    expect(redNames(run({ searchable: waiting }))).toEqual([name]);
  });

  it('fails when under 95% of removed postings are closed in 60 hours; the 36-hour figure is a watch', () => {
    const closing = { ...goodDay(3).closing, within60h: 2_800, within36h: 100 };
    expect(redNames(run({ closing }))).toEqual([
      'Removed posting to closed within 60 hours, on boards free to be read',
    ]);
    const watch = judge(run({ closing: { ...goodDay(3).closing, within36h: 100 } }));
    expect(failed(watch)).toEqual([]);
    expect(watch.filter((v) => !v.pass).map((v) => v.gate)).toEqual([false]);
  });

  it('fails a run of four days or more that judged no removal at 60 hours, and passes a shorter one', () => {
    const name = 'Removed posting to closed within 60 hours, on boards free to be read';
    const none = { ...goodDay(3).closing, judged60h: 0, within60h: 0 };
    // Two or three days: no removal is 60 hours old yet, so there is nothing to judge.
    const short = run({ closing: none });
    expect(redNames(short)).toEqual([]);
    expect(judge(short).find((v) => v.name === name)?.value).toBe('none old enough to judge');
    // A week: removals that old exist, so judging none means the measure is broken.
    const week: RunRecord = {
      ...short,
      days: [...short.days.slice(0, 2), goodDay(3), goodDay(4), goodDay(8, { closing: none })],
    };
    expect(redNames(week)).toEqual([name]);
    expect(judge(week).find((v) => v.name === name)?.value).toContain('the measure is broken');
    const judged: RunRecord = { ...week, days: [...week.days.slice(0, 4), goodDay(8)] };
    expect(redNames(judged)).toEqual([]);
  });

  it('fails when the steps after the crawl cost over two real hours for the first load', () => {
    const processing = {
      ...goodDay(3).processing,
      realMsFirstDay: TARGETS.processingHours * 3_600_000 + 1,
    };
    expect(redNames(run({ processing }))).toEqual([
      'Processing the first load: real time of the steps after the crawl',
    ]);
  });

  it('fails a run that was stopped when its real time ran out, whatever else it measured', () => {
    const red = failed(judge({ ...run(), stalled: { simulatedHour: 1.1, realMinutes: 12 } }));
    expect(red.map((v) => v.name)).toEqual(['The run came to its end']);
    expect(red[0]?.value).toContain('simulated hour 1.1');
  });

  it('judges a one-day run on the first load only, with no upkeep verdict', () => {
    const record: RunRecord = { ...run(), days: [goodDay(1)] };
    expect(judge(record).map((v) => v.name)).not.toContain(
      'New posting to searchable, median after its board was read',
    );
  });

  it('prints every verdict, the planted fault and the real processing time in the report', () => {
    const text = renderReport({ ...run(), fault: 'serial_details' });
    expect(text).toContain('planted fault `serial_details`');
    for (const v of judge(run())) expect(text).toContain(v.name);
    expect(text).toContain('50 minutes of real time');
    expect(text).toContain('added to the simulated clock');
  });
});
