/** The workers' discovery runtime emits the T-714 budget metrics through the redacting logger. */
import { createLogger } from '@autopilot/observability';
import {
  METRIC_EVENTS,
  matchesPattern,
  metricFilterPattern,
} from '@autopilot/observability/alert-rules';
import { captureLogs } from '@autopilot/observability/testing';
import type { Clock, HostBudgetStore } from '@autopilot/sources';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createWorkerDiscoveryRuntime } from './runtime.js';

const HOST = 'boards-api.greenhouse.io';

function memoryStore(now: () => number): HostBudgetStore {
  const counters = new Map<string, { count: number; expiresAt: number }>();
  const values = new Map<string, string>();
  return {
    hit: (key, windowMs) => {
      const t = now();
      const cur = counters.get(key);
      const next =
        cur === undefined || cur.expiresAt <= t
          ? { count: 1, expiresAt: t + windowMs }
          : { count: cur.count + 1, expiresAt: cur.expiresAt };
      counters.set(key, next);
      return Promise.resolve({ count: next.count, ttlMs: next.expiresAt - t });
    },
    get: (key) => Promise.resolve(values.get(key) ?? null),
    set: (key, value) => {
      values.set(key, value);
      return Promise.resolve();
    },
  };
}

function setup(store?: HostBudgetStore) {
  const now = { t: 1_700_000_000_000 };
  const clock: Clock = {
    now: () => now.t,
    sleep: (ms) => {
      now.t += ms;
      return Promise.resolve();
    },
  };
  const capture = captureLogs();
  const log = createLogger({
    service: 'workers',
    env: 'test',
    version: 'x',
    destination: capture.stream,
  });
  const runtime = createWorkerDiscoveryRuntime({
    userAgent: 'AutopilotBot/1.0 (+https://autopilot.example/bot)',
    transport: () =>
      Promise.resolve({ status: 200, headers: {}, body: Readable.from([Buffer.from('[]')]) }),
    resolve: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
    hostPolicy: { maxConcurrent: 1, minIntervalMs: 0 },
    clock,
    budgetStore: store ?? memoryStore(() => now.t),
    log,
  });
  const lines = (event: string) =>
    capture.lines().filter((l) => matchesPattern(metricFilterPattern(event), l));
  return { now, runtime, capture, lines };
}

describe('createWorkerDiscoveryRuntime (T-714 §6.4)', () => {
  it('emits crawl.host.budget_used sampled per host, in the shape the alarm filter reads', async () => {
    const { now, runtime, capture, lines } = setup();
    for (let i = 0; i < 5; i += 1)
      await runtime.fetcher({ url: `https://${HOST}/v1/boards/x/jobs` });
    const used = lines(METRIC_EVENTS.crawlHostBudgetUsed);
    expect(used).toHaveLength(1);
    expect(used[0]).toMatchObject({ hostClass: 'ats_api', ratio: 0 });
    expect(typeof used[0]?.['ratio']).toBe('number');

    now.t += 60_000;
    await runtime.fetcher({ url: `https://${HOST}/v1/boards/x/jobs` });
    expect(lines(METRIC_EVENTS.crawlHostBudgetUsed)).toHaveLength(2);
    expect(capture.raw()).not.toContain(HOST);
  });

  it('emits crawl.budget_unavailable and fetches nothing when the store fails', async () => {
    const down = (): Promise<never> => Promise.reject(new Error('connection refused'));
    const { runtime, lines } = setup({ hit: down, get: down, set: down });
    await expect(runtime.fetcher({ url: `https://${HOST}/v1/boards/x/jobs` })).rejects.toThrow(
      'host budget unavailable',
    );
    expect(lines(METRIC_EVENTS.crawlBudgetUnavailable)).toHaveLength(1);
    expect(lines(METRIC_EVENTS.crawlHostBudgetUsed)).toEqual([]);
  });
});
