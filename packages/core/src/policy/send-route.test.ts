/**
 * T-957 D12 with the T-969 D3 in-app rule and the T-759 order (ADR-0042, the cloud runner first):
 * `chooseSendRoute`, the one pure function that says how an application placed as `send` goes out.
 */
import { describe, expect, it } from 'vitest';
import {
  chooseSendRoute,
  explainSendRoute,
  EXTENSION_FRESH_MS,
  SEND_WAIT_REASONS,
  type SendRouteInput,
} from './send-route.js';

describe('chooseSendRoute (T-957 D12, T-969 D3, T-759)', () => {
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

  // T-759: the cloud runner goes first; the extension only when the runner may not send.
  const stale = { lastSeenAt: ago(EXTENSION_FRESH_MS + 1), paused: false };
  const rows: [string, Partial<SendRouteInput>, string, string | null][] = [
    ['no extension, runner open', { runnerOpen: true }, 'runner', null],
    ['fresh extension, runner open', { extension: fresh, runnerOpen: true }, 'runner', null],
    [
      'paused extension, runner open',
      { extension: { ...fresh, paused: true }, runnerOpen: true },
      'runner',
      null,
    ],
    ['extension away, runner open', { extension: stale, runnerOpen: true }, 'runner', null],
    ['fresh extension, runner closed', { extension: fresh }, 'extension', null],
    ['no extension, runner closed', {}, 'wait', 'runner_closed'],
    [
      'paused extension, runner closed',
      { extension: { ...fresh, paused: true } },
      'wait',
      'extension_paused',
    ],
    [
      'extension seen 10 minutes and 1 ms ago, runner closed',
      { extension: stale },
      'wait',
      'extension_away',
    ],
    [
      'extension seen in the future, runner closed',
      { extension: { lastSeenAt: ago(-1000), paused: false } },
      'wait',
      'extension_away',
    ],
  ];
  it.each(rows)('T-759 route table, the cloud runner first: %s', (_name, patch, route, reason) => {
    expect(chooseSendRoute(input(patch))).toBe(route);
    expect(explainSendRoute(input(patch))).toEqual({ route, reason });
  });

  it('T-759: with the runner closed and no extension able to send, every outside system waits with a reason', () => {
    for (const formHost of ['greenhouse', 'lever', 'ashby'] as const) {
      const got = explainSendRoute(input({ formHost }));
      expect(got).toEqual({ route: 'wait', reason: 'runner_closed' });
    }
    expect(SEND_WAIT_REASONS).toEqual([
      'runner_closed',
      'extension_paused',
      'extension_away',
      'invalid_input',
    ]);
  });

  it('an extension seen just now is fresh, and the window is 10 minutes', () => {
    expect(chooseSendRoute(input({ extension: { lastSeenAt: now, paused: false } }))).toBe(
      'extension',
    );
    expect(EXTENSION_FRESH_MS).toBe(600_000);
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
      expect(explainSendRoute(bad), JSON.stringify(bad)).toEqual({
        route: 'wait',
        reason: 'invalid_input',
      });
    // The same input, valid, is sent: so each refusal above is the schema's.
    expect(chooseSendRoute(ok)).toBe('extension');
  });
});
