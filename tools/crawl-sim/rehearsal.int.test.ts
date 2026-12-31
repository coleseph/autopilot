import { describe, expect, it } from 'vitest';
import { DATABASE_URL } from '../../packages/db/src/__tests__/db.js';
import { failed, judge } from './gates.js';
import type { RunRecord } from './record.js';
import { rehearse } from './rehearsal.js';
import { renderReport } from './report.js';
import { GATE_SIZE } from './sizes.js';

/**
 * Database functions that read the real clock and that a rehearsal calls, each read by a person
 * (T-832 review, condition 3). A new name here means a function decides or stores by the real
 * clock inside a simulated run: read it, and add it only if the real time cannot change a result.
 */
const REAL_CLOCK_READ = new Map([
  // Stores: ids sort by the real time they were made at. Nothing reads the time back out.
  ['uuid_generate_v7', 'stores'],
  // Stores: the trigger behind updated_at. No crawl or processing step reads updated_at.
  ['app_set_updated_at', 'stores'],
  // Compares: refuses to delete a crawl event under a year old. The rehearsal deletes none.
  ['app_crawl_events_guard', 'compares, on delete only'],
]);

const SYSTEMS = ['ashby', 'greenhouse', 'lever', 'recruitee', 'smartrecruiters', 'workable'];
const CI_LIMIT_S = 180;

function print(record: RunRecord): void {
  console.info(renderReport(record));
}

describe.skipIf(DATABASE_URL === undefined)('T-832 crawl rehearsal, merge-gate size', () => {
  it('T-832 AC 3: 80 boards of all six hiring systems, 20 postings or more each, pass every gate in under 3 minutes', async () => {
    const record = await rehearse(GATE_SIZE);
    print(record);
    expect(failed(judge(record))).toEqual([]);
    const last = record.days.at(-1);
    expect(last?.coverage.map((c) => c.ats)).toEqual(SYSTEMS);
    for (const c of last?.coverage ?? []) expect(c.stored, c.ats).toBeGreaterThanOrEqual(20);
    expect(last?.realSeconds).toBeLessThan(CI_LIMIT_S);
    // The week's events that fall inside the gate's three days really happened.
    expect(last?.faults['down']).toBeGreaterThan(0);
    expect(last?.faults['throttled']).toBeGreaterThan(0);
    expect(last?.outcomes['worker_killed']).toBe(1);
    expect(last?.outcomes['deploys']).toBe(1);
    const unread = record.realClockCalls.filter((f) => !REAL_CLOCK_READ.has(f.name));
    expect(unread).toEqual([]);
  }, 600_000);

  it('goes red when the planted fault puts the detail reads back inside the list, and names Greenhouse', async () => {
    const record = await rehearse({ ...GATE_SIZE, days: 1, fault: 'serial_details' });
    print(record);
    const red = failed(judge(record));
    expect(red.map((v) => v.name)).toContain('First load: open jobs stored after 24 hours');
    const coverage = red.find((v) => v.name.startsWith('Coverage'));
    expect(coverage?.value).toContain('greenhouse');
  }, 600_000);
});
