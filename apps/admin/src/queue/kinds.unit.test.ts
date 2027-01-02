import { describe, expect, it } from 'vitest';
import { STAFF_TASK_KINDS } from '@autopilot/contracts';
import { buildQueue, kindsFor, type StaffTask } from './kinds.js';

const NOW = new Date('2027-01-10T12:00:00Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);

describe('staff work queue (T-860)', () => {
  it('T-860 AC 2: a role sees only its kinds, their items and their counts', () => {
    const tasks: StaffTask[] = [
      { kind: 'outbox_dead', ref: 'a', since: hoursAgo(1) },
      { kind: 'board_unconfirmed', ref: 'b', since: null },
    ];
    const none = buildQueue(tasks, 'support', NOW);
    expect(none.items).toEqual([]);
    expect(none.counts).toEqual({});
    expect(none.overdue).toBe(0);
    expect(kindsFor(null)).toEqual([]);
    const admin = buildQueue(tasks, 'admin', NOW);
    expect(admin.items.map((i) => i.ref).sort()).toEqual(['a', 'b']);
    expect(admin.counts['outbox_dead']).toBe(1);
  });

  it('T-860 AC 2: the summary counts waiting, new, due within a day and overdue, for the role only', () => {
    const tasks: StaffTask[] = [
      { kind: 'outbox_dead', ref: 'new', since: hoursAgo(2) },
      { kind: 'outbox_dead', ref: 'soon', since: hoursAgo(20) },
      { kind: 'outbox_dead', ref: 'late', since: hoursAgo(30) },
      { kind: 'board_unconfirmed', ref: 'b', since: null },
    ];
    const admin = buildQueue(tasks, 'admin', NOW);
    expect(admin.summary.find((s) => s.kind === 'outbox_dead')).toMatchObject({
      waiting: 3,
      arrivedLastDay: 2,
      dueWithinDay: 2,
      overdue: 1,
    });
    expect(buildQueue(tasks, 'support', NOW).summary).toEqual([]);
  });

  it('T-860 AC 3: an item past its promised time is overdue and sorts first', () => {
    const view = buildQueue(
      [
        { kind: 'outbox_dead', ref: 'fresh', since: hoursAgo(2) },
        { kind: 'outbox_dead', ref: 'late', since: hoursAgo(30) },
      ],
      'admin',
      NOW,
    );
    expect(view.items.map((i) => i.ref)).toEqual(['late', 'fresh']);
    expect(view.overdue).toBe(1);
    expect(view.items[0]?.promiseAt?.toISOString()).toBe('2027-01-10T06:00:00.000Z');
  });

  it('T-860 AC 1: kinds are unique and each names a support_ source', () => {
    expect(new Set(STAFF_TASK_KINDS.map((k) => k.kind)).size).toBe(STAFF_TASK_KINDS.length);
    for (const k of STAFF_TASK_KINDS) expect(k.source).toMatch(/^support_/u);
  });
});
