import type { DataAccess } from '@autopilot/db';
import { originIt } from '@autopilot/observability/testing';
import { describe, expect, it as vitestIt, vi } from 'vitest';
import { EXPIRY_LAG_ALARM_SECONDS, runVisibilityExpire } from './expire.js';

const it = originIt(vitestIt);

function data(report: object) {
  const withSystemTx = vi.fn((_req: unknown, fn: (tx: unknown) => Promise<unknown>) =>
    fn({ execute: () => Promise.resolve({ rows: [{ r: report }] }) }),
  );
  return { withSystemTx, access: { withSystemTx } as unknown as DataAccess };
}

describe('T-975 expiry sweep', () => {
  it('T-975 AC 2: opens one visibility_expire transaction and reports what it removed', async () => {
    const d = data({ expired: 2, cardsRemoved: 2, lagSeconds: 40 });
    const onLag = vi.fn();
    const out = await runVisibilityExpire({ data: d.access, onLag });
    expect(out).toEqual({ expired: 2, cardsRemoved: 2, lagSeconds: 40, lagAlarm: false });
    expect(d.withSystemTx).toHaveBeenCalledTimes(1);
    expect(d.withSystemTx.mock.calls[0]?.[0]).toMatchObject({ scope: 'visibility_expire' });
    expect(onLag).toHaveBeenCalledWith(40);
  });

  it('T-975 AC 2: a lag above 120 seconds raises the alarm flag', async () => {
    const d = data({ expired: 1, cardsRemoved: 1, lagSeconds: EXPIRY_LAG_ALARM_SECONDS + 1 });
    expect((await runVisibilityExpire({ data: d.access })).lagAlarm).toBe(true);
    const ok = data({ expired: 0, cardsRemoved: 0, lagSeconds: EXPIRY_LAG_ALARM_SECONDS });
    expect((await runVisibilityExpire({ data: ok.access })).lagAlarm).toBe(false);
  });
});
