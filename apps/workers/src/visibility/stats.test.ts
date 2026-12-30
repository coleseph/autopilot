import type { DataAccess } from '@autopilot/db';
import { originIt } from '@autopilot/observability/testing';
import { describe, expect, it as vitestIt, vi } from 'vitest';
import { runCardStats } from './stats.js';

const it = originIt(vitestIt);

describe('T-975 card counts job', () => {
  it('opens one visibility_stats transaction and returns the rows it counted', async () => {
    const withSystemTx = vi.fn((_req: unknown, fn: (tx: unknown) => Promise<number>) =>
      fn({ execute: () => Promise.resolve({ rows: [{ n: 7 }] }) }),
    );
    const n = await runCardStats({ data: { withSystemTx } as unknown as DataAccess });
    expect(n).toBe(7);
    expect(withSystemTx).toHaveBeenCalledTimes(1);
    expect(withSystemTx.mock.calls[0]?.[0]).toMatchObject({ scope: 'visibility_stats' });
  });
});
