/**
 * T-718 part 1: the instrument wrappers (D2), the attribute allow-list (AC 3) and the EMF exporter
 * (D1), through a real MeterProvider whose EMF lines are captured instead of written to stdout.
 */
import { routes } from '@autopilot/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { COLUMNS } from './classification.generated.js';
import { EmfMetricExporter } from './emf.js';
import { initMetrics, type MetricsHandle } from './init.js';
import {
  defineCounter,
  defineGauge,
  defineHistogram,
  droppedMetricPoints,
  DURATION_BUCKETS_MS,
  METRIC_ATTRIBUTES,
  MetricAttributeError,
  setMetricsStrict,
  statusClass,
} from './metrics.js';

interface EmfDoc {
  _aws: {
    Timestamp: number;
    CloudWatchMetrics: {
      Namespace: string;
      Dimensions: string[][];
      Metrics: { Name: string; Unit: string }[];
    }[];
  };
  [key: string]: unknown;
}

let n = 0;
const unique = (base: string) => {
  n += 1;
  return `test.${base}_${String(n)}`;
};

describe('metric wrappers (T-718 D2)', () => {
  afterEach(() => {
    setMetricsStrict(true);
  });

  it('refuses an instrument with an attribute off the list, or outcome without tokens', () => {
    expect(() =>
      defineCounter({
        name: unique('bad'),
        description: 'x',
        unit: '1',
        attributes: ['user_id' as never],
      }),
    ).toThrow(MetricAttributeError);
    expect(() =>
      defineCounter({ name: unique('bad'), description: 'x', unit: '1', attributes: ['outcome'] }),
    ).toThrow(/token list/);
    expect(() =>
      defineCounter({ name: 'NoDots', description: 'x', unit: '1', attributes: [] }),
    ).toThrow(/bad metric name/);
    const name = unique('twice');
    defineCounter({ name, description: 'x', unit: '1', attributes: [] });
    expect(() => defineCounter({ name, description: 'x', unit: '1', attributes: [] })).toThrow(
      /twice/,
    );
  });

  it('throws on a bad value in strict mode, and drops and counts it otherwise', () => {
    const c = defineCounter({
      name: unique('runs'),
      description: 'x',
      unit: '1',
      attributes: ['topic', 'outcome'],
      outcomes: ['ok', 'failed'],
    });
    c.add(1, { topic: 'workflow.match_profile', outcome: 'ok' });
    expect(() => {
      c.add(1, { topic: 'not.a_topic', outcome: 'ok' });
    }).toThrow(/bad topic/);
    expect(() => {
      c.add(1, { topic: 'workflow.match_profile', outcome: 'other' as never });
    }).toThrow(/outcome other/);
    expect(() => {
      c.add(1, { topic: 'workflow.match_profile', outcome: 'ok', userId: 'u' } as never);
    }).toThrow(/not declared/);
    expect(() => {
      c.add(1, { outcome: 'ok' } as never);
    }).toThrow(/missing/);
    setMetricsStrict(false);
    const before = droppedMetricPoints();
    c.add(1, { topic: 'someone@example.com', outcome: 'ok' });
    expect(droppedMetricPoints()).toBe(before + 1);
  });

  it('maps an unknown route to unmatched and an unknown error code to other', () => {
    const domain = METRIC_ATTRIBUTES.route;
    expect(domain.kind === 'enum' && domain.fallback).toBe('unmatched');
    expect(
      METRIC_ATTRIBUTES.error_code.kind === 'enum' && METRIC_ATTRIBUTES.error_code.fallback,
    ).toBe('other');
  });

  it('gives each status its class', () => {
    expect([200, 204, 301, 404, 429, 500, 503].map(statusClass)).toEqual([
      '2xx',
      '2xx',
      '3xx',
      '4xx',
      '4xx',
      '5xx',
      '5xx',
    ]);
  });
});

describe('attribute allow-list (T-718 AC 3)', () => {
  const sensitive = new Set(
    Object.entries(COLUMNS)
      .filter(([, v]) => v.cls === 'S2' || v.cls === 'S3')
      .map(([k]) => k.slice(k.indexOf('.') + 1)),
  );

  it('no attribute name is an id, or an S2 or S3 column of the register', () => {
    for (const name of Object.keys(METRIC_ATTRIBUTES)) {
      expect(sensitive.has(name), name).toBe(false);
      expect(/(^|_)id$|Id$|email|name$|path|url|text/i.test(name), name).toBe(false);
    }
  });

  it('every attribute has a closed domain: enums, a bounded pattern, or declared outcome tokens', () => {
    for (const [name, d] of Object.entries(METRIC_ATTRIBUTES)) {
      if (d.kind === 'enum') {
        expect(d.values.size, name).toBeGreaterThan(0);
        for (const v of d.values) expect(v, name).toMatch(/^[A-Za-z0-9_.]{1,64}$/);
      }
    }
    expect(METRIC_ATTRIBUTES.workflow.kind).toBe('pattern');
  });

  it('the route domain is exactly the contract registry plus unmatched (cardinality pin)', () => {
    const d = METRIC_ATTRIBUTES.route;
    if (d.kind !== 'enum') throw new Error('route must be an enum');
    expect([...d.values].sort()).toEqual([...Object.keys(routes), 'unmatched'].sort());
    for (const id of Object.keys(routes)) expect(id).not.toMatch(/\//);
  });
});

describe('EMF exporter (T-718 D1)', () => {
  let lines: EmfDoc[];
  let handle: MetricsHandle;

  beforeEach(() => {
    lines = [];
    handle = initMetrics({
      mode: 'emf',
      service: 'api',
      intervalMs: 3_600_000,
      exporter: new EmfMetricExporter({
        namespace: 'Test/App',
        write: (l) => lines.push(JSON.parse(l) as EmfDoc),
      }),
    });
  });
  afterEach(async () => {
    await handle.shutdown();
  });

  const byName = (name: string) => lines.filter((l) => name in l);

  it('writes nothing when no instrument recorded anything', async () => {
    await handle.forceFlush();
    expect(lines).toEqual([]);
  });

  it('writes a counter as one EMF document per dimension set, with delta values', async () => {
    const name = unique('requests');
    const c = defineCounter({
      name,
      description: 'x',
      unit: '1',
      attributes: ['route', 'method', 'status_class'],
    });
    c.add(1, { route: 'health.live', method: 'GET', status_class: '2xx' });
    c.add(2, { route: 'health.live', method: 'GET', status_class: '2xx' });
    c.add(1, { route: '/v1/users/123', method: 'GET', status_class: '4xx' });
    await handle.forceFlush();
    const docs = byName(name);
    expect(docs).toHaveLength(2);
    const ok = docs.find((d) => d.route === 'health.live');
    expect(ok?.[name]).toBe(3);
    expect(ok?._aws.CloudWatchMetrics).toEqual([
      {
        Namespace: 'Test/App',
        Dimensions: [['method', 'route', 'status_class']],
        Metrics: [{ Name: name, Unit: 'Count' }],
      },
    ]);
    expect(typeof ok?._aws.Timestamp).toBe('number');
    // A raw path never becomes a dimension.
    expect(docs.find((d) => d.status_class === '4xx')?.route).toBe('unmatched');
    // Delta: the next export starts from zero.
    lines = [];
    c.add(1, { route: 'health.live', method: 'GET', status_class: '2xx' });
    await handle.forceFlush();
    expect(byName(name).find((d) => d.route === 'health.live')?.[name]).toBe(1);
  });

  it('writes a histogram as Values and Counts at bucket bounds, the overflow at its max', async () => {
    const name = unique('duration');
    const h = defineHistogram({
      name,
      description: 'x',
      unit: 'ms',
      attributes: ['route'],
      boundaries: DURATION_BUCKETS_MS,
    });
    for (const v of [3, 4, 40, 45000, 60000]) h.record(v, { route: 'health.live' });
    await handle.forceFlush();
    const [doc] = byName(name);
    expect(doc?.[name]).toEqual({ Values: [5, 50, 60000], Counts: [2, 1, 2] });
    expect(doc?._aws.CloudWatchMetrics[0]?.Metrics).toEqual([{ Name: name, Unit: 'Milliseconds' }]);
    expect(JSON.stringify(doc)).not.toMatch(/Infinity|null/);
  });

  it('adds rollup dimension sets, so CloudWatch also publishes sums over the left-out attributes', async () => {
    const name = unique('runs');
    const c = defineCounter({
      name,
      description: 'x',
      unit: '1',
      attributes: ['workflow', 'outcome'],
      outcomes: ['ok', 'failed'],
      rollups: [['outcome'], []],
    });
    c.add(1, { workflow: 'a.b', outcome: 'failed' });
    await handle.forceFlush();
    expect(byName(name)[0]?._aws.CloudWatchMetrics[0]?.Dimensions).toEqual([
      ['outcome', 'workflow'],
      ['outcome'],
      [],
    ]);
    expect(() =>
      defineCounter({
        name: unique('bad_rollup'),
        description: 'x',
        unit: '1',
        attributes: ['route'],
        rollups: [['method' as 'route']],
      }),
    ).toThrow(/rollup attribute method/);
  });

  it('reports a gauge every interval until it changes, with no dimensions when it has none', async () => {
    const name = unique('oldest_pending_seconds');
    const g = defineGauge({ name, description: 'x', unit: 's', attributes: [] });
    g.set(0, {});
    await handle.forceFlush();
    await handle.forceFlush();
    const docs = byName(name);
    expect(docs.map((d) => d[name])).toEqual([0, 0]);
    expect(docs[0]?._aws.CloudWatchMetrics[0]?.Dimensions).toEqual([[]]);
    lines = [];
    g.set(42, {});
    await handle.forceFlush();
    expect(byName(name).map((d) => d[name])).toEqual([42]);
  });

  it('stops reporting a gauge value older than its ttl (a task that no longer sets it)', async () => {
    const name = unique('fresh_ratio');
    let clock = 1_000;
    const g = defineGauge(
      { name, description: 'x', unit: '1', attributes: [], ttlMs: 90_000 },
      () => clock,
    );
    g.set(0.5, {});
    clock += 60_000;
    await handle.forceFlush();
    expect(byName(name).map((d) => d[name])).toEqual([0.5]);
    clock += 60_000;
    lines = [];
    await handle.forceFlush();
    expect(byName(name)).toEqual([]);
    g.set(0.9, {});
    await handle.forceFlush();
    expect(byName(name).map((d) => d[name])).toEqual([0.9]);
  });
});
