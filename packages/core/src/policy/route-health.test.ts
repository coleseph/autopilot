import { describe, expect, it } from 'vitest';

import {
  decideRouteHealth,
  isConfidentDrop,
  ROUTE_HEALTH_MARGIN,
  ROUTE_HEALTH_MIN_SAMPLE,
  upperBoundOfDrop,
  type RouteWindow,
} from './route-health.js';

const arm = (sends: number, rate: number): RouteWindow['auto'] => ({
  sends,
  confirmed: Math.round(sends * rate),
  fit: null,
});
const win = (auto: RouteWindow['auto'], hand: RouteWindow['hand']): RouteWindow => ({
  auto,
  hand,
  incident: null,
});

describe('decideRouteHealth (T-959 D7, D8)', () => {
  it('T-959 AC 4: no conclusion means no change, and nothing ever widens', () => {
    const rows: [string, RouteWindow, string][] = [
      [
        '99 automatic sends with a big drop',
        win(arm(99, 0.1), arm(500, 0.8)),
        'insufficient_sample',
      ],
      ['99 hand sends with a big drop', win(arm(500, 0.1), arm(99, 0.8)), 'insufficient_sample'],
      ['no sends at all', win(arm(0, 0), arm(0, 0)), 'insufficient_sample'],
      ['a drop within the 5-point margin', win(arm(2000, 0.57), arm(2000, 0.6)), 'no_change'],
      [
        'a clear 6-point drop that is not yet certain',
        win(arm(100, 0.54), arm(100, 0.6)),
        'no_change',
      ],
      ['the same rate', win(arm(400, 0.6), arm(400, 0.6)), 'no_change'],
      ['a better automatic rate', win(arm(400, 0.9), arm(400, 0.5)), 'no_change'],
      ['every send confirmed in both arms', win(arm(150, 1), arm(150, 1)), 'no_change'],
    ];
    for (const [name, w, want] of rows) {
      expect(decideRouteHealth(w).decision, name).toBe(want);
    }
  });

  it('T-959 AC 3: a window where automatic sends drop clearly below hand sends closes the route', () => {
    const got = decideRouteHealth(win(arm(300, 0.4), arm(300, 0.6)));
    expect(got).toMatchObject({ decision: 'close', reason: 'confirmations_dropped' });
    expect(got.upperBound).toBeLessThan(-0.05);
  });

  it('uses d + 2.326·se < −0.05 exactly, at the minimum sample', () => {
    const n = ROUTE_HEALTH_MIN_SAMPLE;
    // pa = 0.40, ph = 0.60: se = sqrt(0.24/100 + 0.24/100) = 0.06928; d + z·se = -0.0389 (stays)
    expect(decideRouteHealth(win(arm(n, 0.4), arm(n, 0.6))).decision).toBe('no_change');
    // pa = 0.35, ph = 0.60: se = 0.06837; d + z·se = -0.0910 (closes)
    expect(decideRouteHealth(win(arm(n, 0.35), arm(n, 0.6))).decision).toBe('close');
    expect(upperBoundOfDrop({ sends: n, confirmed: 40 }, { sends: n, confirmed: 60 })).toBeCloseTo(
      -0.03885,
      4,
    );
  });

  it('closes only strictly below the margin, and has no bound for an empty arm', () => {
    expect(isConfidentDrop(-ROUTE_HEALTH_MARGIN)).toBe(false);
    expect(isConfidentDrop(-ROUTE_HEALTH_MARGIN - 1e-9)).toBe(true);
    expect(upperBoundOfDrop({ sends: 0, confirmed: 0 }, { sends: 10, confirmed: 5 })).toBeNull();
    expect(upperBoundOfDrop({ sends: 10, confirmed: 5 }, { sends: 0, confirmed: 0 })).toBeNull();
  });

  it('accepts fit spreads from 0 to 100 and refuses any outside', () => {
    const n = ROUTE_HEALTH_MIN_SAMPLE;
    const withFit = (fit: { p25: number; p50: number; p75: number }): unknown => ({
      auto: { ...arm(n, 0.6), fit },
      hand: { ...arm(n, 0.6), fit },
      incident: null,
    });
    expect(decideRouteHealth(withFit({ p25: 0, p50: 50, p75: 100 })).decision).toBe('no_change');
    for (const fit of [
      { p25: -1, p50: 50, p75: 60 },
      { p25: 101, p50: 50, p75: 60 },
      { p25: 10, p50: -1, p75: 60 },
      { p25: 10, p50: 101, p75: 60 },
      { p25: 10, p50: 50, p75: -1 },
      { p25: 10, p50: 50, p75: 101 },
    ])
      expect(decideRouteHealth(withFit(fit)).decision).toBe('invalid_window');
  });

  it('an incident closes at once, whatever the sample', () => {
    for (const incident of [
      'submit_without_intent',
      'duplicate_send',
      'check_mishandled',
    ] as const) {
      const got = decideRouteHealth({ ...win(arm(3, 1), arm(0, 0)), incident });
      expect(got).toEqual({ decision: 'close', reason: incident, upperBound: null });
    }
  });

  it('decides nothing on a window that does not parse', () => {
    const bad: unknown[] = [
      undefined,
      {},
      { ...win(arm(10, 0), arm(10, 0)), incident: 'other' },
      { auto: { sends: 5, confirmed: 6, fit: null }, hand: arm(5, 0), incident: null },
      { auto: { sends: -1, confirmed: 0, fit: null }, hand: arm(5, 0), incident: null },
      { auto: { sends: 1.5, confirmed: 0, fit: null }, hand: arm(5, 0), incident: null },
      { ...win(arm(10, 0), arm(10, 0)), extra: true },
      {
        auto: { sends: 10, confirmed: 1, fit: { p25: 0, p50: 50, p75: 101 } },
        hand: arm(10, 0),
        incident: null,
      },
    ];
    for (const w of bad) expect(decideRouteHealth(w).decision).toBe('invalid_window');
  });

  it('never returns anything but close, no_change, insufficient_sample or invalid_window', () => {
    const seen = new Set<string>();
    for (const na of [0, 50, 100, 1000])
      for (const nh of [0, 50, 100, 1000])
        for (const pa of [0, 0.3, 0.6, 1])
          for (const ph of [0, 0.3, 0.6, 1])
            seen.add(decideRouteHealth(win(arm(na, pa), arm(nh, ph))).decision);
    expect([...seen].every((d) => ['close', 'no_change', 'insufficient_sample'].includes(d))).toBe(
      true,
    );
  });
});
