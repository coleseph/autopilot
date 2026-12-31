import type { DataAccess } from '@autopilot/db';
import { originIt } from '@autopilot/observability/testing';
import { describe, expect, it as vitestIt, vi } from 'vitest';

const it = originIt(vitestIt);

const enqueue = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));
vi.mock('@autopilot/db', async (orig) => ({
  ...(await orig()),
  dueReminders: () =>
    Promise.resolve([
      { userId: 'u1', step: 1 },
      { userId: 'u2', step: 2 },
    ]),
  enqueueOutbox: enqueue,
}));
const { runVisibilityReminders } = await import('./remind.js');

describe('T-975 reminders', () => {
  it('T-975 AC 2: finds the due reminders in one visibility_expire step and queues one notice per user with the day in the key', async () => {
    const withSystemTx = vi.fn((_req: unknown, fn: (tx: unknown) => Promise<unknown>) => fn({}));
    const n = await runVisibilityReminders({
      data: { withSystemTx } as unknown as DataAccess,
      now: () => new Date('2027-01-02T10:00:00Z'),
    });
    expect(n).toBe(2);
    expect(withSystemTx.mock.calls[0]?.[0]).toMatchObject({ scope: 'visibility_expire' });
    expect(withSystemTx.mock.calls[1]?.[0]).toMatchObject({ scope: 'workflow_step', userId: 'u1' });
    expect(enqueue).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        topic: 'notify.visibility_ending',
        payload: { userId: 'u2', step: 2 },
        idempotencyKey: 'notify.visibility_ending:u2:2:2027-01-02',
      }),
    );
  });
});
