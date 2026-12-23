/** T-728 D7 and review condition 5: SCHEDULE_SCALE scales periods only. */
import { SCHEDULED_JOBS } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { scaledCadence } from './scheduled.js';

describe('scaledCadence', () => {
  it('divides every period, keeps timeouts and keeps the stale limit at two real periods', () => {
    const scaled = scaledCadence(600);
    for (const [name, spec] of Object.entries(SCHEDULED_JOBS) as [
      string,
      { everyMs: number; timeoutMs: number; staleAfterMs?: number },
    ][]) {
      const s = scaled[name as keyof typeof scaled];
      expect(s.everyMs).toBe(Math.max(1000, Math.round(spec.everyMs / 600)));
      expect(s.timeoutMs).toBe(spec.timeoutMs);
      expect(s.staleAfterMs).toBe(spec.staleAfterMs ?? spec.everyMs * 2);
    }
  });

  it('never goes under a 1 s period and refuses a bad scale', () => {
    for (const s of Object.values(scaledCadence(3600)))
      expect(s.everyMs).toBeGreaterThanOrEqual(1000);
    expect(() => scaledCadence(0)).toThrow();
    expect(() => scaledCadence(1.5)).toThrow();
  });
});
