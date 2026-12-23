/** The scanner signature age gauge (T-718): the age comes from clamd and is never negative. */
import { OPS_ALARMS } from '@autopilot/observability/alert-rules';
import { describe, expect, it, vi } from 'vitest';
import {
  pollSignatureAge,
  startSignatureMonitor,
  UNKNOWN_SIGNATURE_AGE_SECONDS,
} from './signature-monitor.js';

const NOW = Date.parse('2026-12-23T12:00:00Z');

describe('pollSignatureAge', () => {
  it('is the seconds since the signature database was built', async () => {
    const scanner = { signaturesAt: () => Promise.resolve(new Date('2026-12-22T10:00:00Z')) };
    expect(await pollSignatureAge(scanner, () => NOW)).toBe(26 * 3600);
  });

  it('is zero for a database dated in the future (clock skew)', async () => {
    const scanner = { signaturesAt: () => Promise.resolve(new Date(NOW + 5_000)) };
    expect(await pollSignatureAge(scanner, () => NOW)).toBe(0);
  });

  it('reports nothing when the scanner cannot be asked or has no VERSION', async () => {
    expect(
      await pollSignatureAge({ signaturesAt: () => Promise.reject(new Error('down')) }),
    ).toBeNull();
    expect(await pollSignatureAge({})).toBeNull();
  });
});

describe('startSignatureMonitor', () => {
  it('polls at once and on every interval, and stops when told', async () => {
    vi.useFakeTimers();
    try {
      const signaturesAt = vi.fn(() => Promise.resolve(new Date()));
      const stop = startSignatureMonitor({ signaturesAt }, 1_000);
      expect(signaturesAt).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(2_500);
      expect(signaturesAt).toHaveBeenCalledTimes(3);
      stop();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(signaturesAt).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does nothing for a scanner without VERSION', () => {
    const stop = startSignatureMonitor({});
    expect(() => {
      stop();
    }).not.toThrow();
  });
});

describe('an unreadable VERSION reply', () => {
  it('sets a value above the stale threshold and says so once per poll', async () => {
    const onUnknown = vi.fn();
    const age = await pollSignatureAge(
      { signaturesAt: () => Promise.resolve(null) },
      () => NOW,
      onUnknown,
    );
    expect(age).toBe(UNKNOWN_SIGNATURE_AGE_SECONDS);
    expect(age).toBeGreaterThan(OPS_ALARMS.scannerSignatureStaleSeconds);
    expect(onUnknown).toHaveBeenCalledTimes(1);
  });

  it('is not reported for an unreachable clamd', async () => {
    const onUnknown = vi.fn();
    const age = await pollSignatureAge(
      { signaturesAt: () => Promise.reject(new Error('down')) },
      () => NOW,
      onUnknown,
    );
    expect(age).toBeNull();
    expect(onUnknown).not.toHaveBeenCalled();
  });
});
