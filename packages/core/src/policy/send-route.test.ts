/**
 * T-957 D12 with the T-969 D3 in-app rule: `chooseSendRoute`, the one pure function that says how
 * an application placed as `send` goes out.
 */
import { describe, expect, it } from 'vitest';
import {
  chooseSendRoute,
  EXTENSION_FRESH_MS,
  RUNNER_QUIET_MS,
  type SendRouteInput,
} from './send-route.js';

describe('chooseSendRoute (T-957 D12, T-969 D3)', () => {
  const now = new Date('2026-12-26T12:00:00Z');
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const input = (patch: Partial<SendRouteInput>): SendRouteInput => ({
    formHost: 'greenhouse',
    extension: null,
    runnerOpen: false,
    now,
    ...patch,
  });
  const fresh = { lastSeenAt: ago(EXTENSION_FRESH_MS), paused: false };

  it('an in-app job always goes in the app, whatever else is open', () => {
    for (const extension of [null, fresh])
      for (const runnerOpen of [true, false])
        expect(chooseSendRoute(input({ formHost: 'autopilot', extension, runnerOpen }))).toBe(
          'in_app',
        );
  });

  it('no outside job ever goes in the app', () => {
    for (const formHost of ['greenhouse', 'lever', 'ashby'] as const)
      for (const extension of [null, fresh])
        for (const runnerOpen of [true, false])
          expect(chooseSendRoute(input({ formHost, extension, runnerOpen }))).not.toBe('in_app');
  });

  const rows: [string, Partial<SendRouteInput>, string][] = [
    ['fresh extension', { extension: fresh }, 'extension'],
    ['fresh extension beats an open runner', { extension: fresh, runnerOpen: true }, 'extension'],
    ['paused extension', { extension: { ...fresh, paused: true } }, 'wait'],
    [
      'extension seen 10 minutes and 1 ms ago',
      { extension: { lastSeenAt: ago(EXTENSION_FRESH_MS + 1), paused: false } },
      'wait',
    ],
    [
      'extension seen in the future',
      { extension: { lastSeenAt: ago(-1000), paused: false } },
      'wait',
    ],
    ['no extension, runner open', { runnerOpen: true }, 'runner'],
    ['no extension, runner closed', {}, 'wait'],
    [
      'extension seen within 24 hours, runner open',
      { extension: { lastSeenAt: ago(RUNNER_QUIET_MS), paused: false }, runnerOpen: true },
      'wait',
    ],
    [
      'extension quiet for over 24 hours, runner open',
      { extension: { lastSeenAt: ago(RUNNER_QUIET_MS + 1), paused: true }, runnerOpen: true },
      'runner',
    ],
  ];
  it.each(rows)('%s', (_name, patch, want) => {
    expect(chooseSendRoute(input(patch))).toBe(want);
  });

  it('an extension seen just now is fresh, and the windows are 10 minutes and 24 hours', () => {
    expect(chooseSendRoute(input({ extension: { lastSeenAt: now, paused: false } }))).toBe(
      'extension',
    );
    expect([EXTENSION_FRESH_MS, RUNNER_QUIET_MS]).toEqual([600_000, 86_400_000]);
  });

  it('waits on input that does not validate', () => {
    const ok = input({ extension: fresh });
    for (const bad of [
      null,
      {},
      { ...ok, formHost: 'workday' },
      { ...ok, extra: 1 },
      { ...ok, runnerOpen: 'true' },
      { ...ok, now: '2026-12-26' },
      { ...ok, extension: { ...fresh, paused: 'no' } },
      { ...ok, extension: { ...fresh, lastSeenAt: '2026-12-26' } },
      { ...ok, extension: { ...fresh, extra: 1 } },
      { ...ok, extension: undefined },
    ])
      expect(chooseSendRoute(bad), JSON.stringify(bad)).toBe('wait');
    // The same input, valid, is sent: so each refusal above is the schema's.
    expect(chooseSendRoute(ok)).toBe('extension');
  });
});
