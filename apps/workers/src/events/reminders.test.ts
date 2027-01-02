import type { DataAccess } from '@autopilot/db';
import { originIt } from '@autopilot/observability/testing';
import { describe, expect, it as vitestIt, vi } from 'vitest';
import { eventReminderContent } from '../notify/kinds.js';
import { REMINDER_BATCH, runEventReminders } from './reminders.js';

const it = originIt(vitestIt);
const db = vi.hoisted(() => ({ dueEventReminders: vi.fn(), enqueueOutbox: vi.fn() }));
vi.mock('@autopilot/db', () => db);

const U = '018f0000-0000-7000-8000-000000000001';
const E = '018f0000-0000-7000-8000-0000000000e1';
const scopes: string[] = [];
const data = {
  withSystemTx: (req: { scope: string }, fn: (tx: unknown) => Promise<unknown>) => {
    scopes.push(req.scope);
    return fn({});
  },
} as unknown as DataAccess;

describe('event reminders (T-837 part 2e)', () => {
  it('finds what is due in the event_sweep scope and queues one notice each, keyed by kind', async () => {
    db.dueEventReminders.mockResolvedValueOnce([
      { userId: U, eventId: E, kind: 'day' },
      { userId: U, eventId: E, kind: 'hour' },
    ]);
    expect(await runEventReminders({ data })).toBe(2);
    expect(scopes).toEqual(['event_sweep', 'workflow_step', 'workflow_step']);
    expect(db.dueEventReminders).toHaveBeenCalledWith({}, REMINDER_BATCH);
    const keys = (
      db.enqueueOutbox.mock.calls as unknown as [unknown, { idempotencyKey: string }][]
    ).map((c) => c[1].idempotencyKey);
    expect(keys).toEqual([
      `notify.event_reminder:${U}:${E}:day`,
      `notify.event_reminder:${U}:${E}:hour`,
    ]);
    expect(db.enqueueOutbox.mock.calls[0]?.[1]).toMatchObject({
      topic: 'notify.event_reminder',
      payload: { userId: U, eventId: E, kind: 'day' },
    });
  });

  it('queues nothing when nothing is due', async () => {
    db.dueEventReminders.mockResolvedValueOnce([]);
    db.enqueueOutbox.mockClear();
    expect(await runEventReminders({ data })).toBe(0);
    expect(db.enqueueOutbox).not.toHaveBeenCalled();
  });

  vitestIt('says when the event starts and links to its page, with no title or name', () => {
    const titles = (['week', 'day', 'hour'] as const).map((k) => eventReminderContent(k, E).title);
    expect(titles).toEqual([
      'Your event starts in a week',
      'Your event starts tomorrow',
      'Your event starts in an hour',
    ]);
    const c = eventReminderContent('hour', E);
    expect(c.kind).toBe('event_reminder');
    expect(c.link).toBe(`/events/${E}`);
  });
});
