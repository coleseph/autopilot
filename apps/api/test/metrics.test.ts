/**
 * T-718 AC 1: every route emits request rate, errors and duration by route id. The whole real
 * route table is driven through the authorization matrix (4 callers per route), and the EMF lines
 * the exporter writes are read back: each route has 4 requests and 4 durations under its contract
 * id, never a URL. A path no contract matches counts as `unmatched`.
 */
import { routeTable } from '@autopilot/contracts';
import {
  EmfMetricExporter,
  initMetrics,
  metricDimensionSets,
  type MetricsHandle,
} from '@autopilot/observability';
import { EMF_DIMENSION_SETS } from '@autopilot/observability/alert-rules';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CALLERS, runMatrix } from './authz-matrix';
import { createTestAuth } from './auth-helpers';
import { fixtures } from './fixtures';
import { R1, testApp, USER_A, USER_B } from './helpers';

type Doc = Record<string, unknown> & { route?: string; status_class?: string; method?: string };

describe('per-route request metrics (T-718 AC 1)', () => {
  let docs: Doc[] = [];
  let meters: MetricsHandle;
  let app: FastifyInstance;

  beforeAll(async () => {
    meters = initMetrics({
      mode: 'emf',
      service: 'api',
      intervalMs: 3_600_000,
      exporter: new EmfMetricExporter({ write: (l) => docs.push(JSON.parse(l) as Doc) }),
    });
    const auth = createTestAuth();
    auth.provider.sessions.set(R1, {
      sid: R1,
      providerUserId: `idp-${USER_A}`,
      authTime: 0,
      authMethod: 'passkey',
      createdAt: 0,
      lastActiveAt: 0,
      ip: '203.0.113.9',
      userAgent: 'Mozilla/5.0 Chrome/130 Mac OS X',
    });
    auth.pairings.rows.push({
      userId: USER_A,
      hash: 'h',
      familyId: 'f',
      pairingId: R1,
      label: 'd',
      createdAt: auth.now(),
      expiresAt: auth.now() + 86_400_000,
    });
    for (const u of [USER_A, USER_B]) auth.provider.factors.set(`idp-${u}`, [{ id: 'totp-1' }]);
    // A phone's session routes find the provider user through the identity store (T-906).
    for (const u of [USER_A, USER_B]) auth.identities.byProvider.set(`idp-${u}`, u);
    app = await testApp({ auth: auth.services }, {});
  });
  afterAll(async () => {
    await meters.shutdown();
  });

  const sums = (name: string) => {
    const by = new Map<string, number>();
    for (const d of docs) {
      const v = d[name];
      if (v === undefined) continue;
      const n =
        typeof v === 'number' ? v : (v as { Counts: number[] }).Counts.reduce((a, b) => a + b, 0);
      by.set(String(d.route), (by.get(String(d.route)) ?? 0) + n);
    }
    return by;
  };

  it('counts and times every route of the real table by its contract id', async () => {
    docs = [];
    expect(await runMatrix(app, routeTable, fixtures)).toEqual([]);
    await meters.forceFlush();
    const requests = sums('http.server.requests');
    const durations = sums('http.server.duration');
    for (const c of routeTable) {
      expect(requests.get(c.id), c.id).toBe(CALLERS.length);
      expect(durations.get(c.id), c.id).toBe(CALLERS.length);
    }
    // Only contract ids appear: no URL, no id, nothing outside the registry.
    const ids = new Set<string>(routeTable.map((c) => c.id));
    for (const route of requests.keys()) expect(ids.has(route), route).toBe(true);
    for (const d of docs.filter((x) => 'http.server.requests' in x)) {
      expect(Object.keys(d).sort()).toEqual(
        ['_aws', 'http.server.requests', 'method', 'route', 'status_class'].sort(),
      );
      expect(d.status_class).toMatch(/^[2-5]xx$/);
    }
    // T-718 §4: the SLO counters leave out the health routes (unmatched is covered below).
    const total = (name: string, pick: (d: Doc) => boolean) =>
      docs
        .filter((d) => name in d && pick(d))
        .reduce((a, d) => {
          const v = d[name];
          return (
            a +
            (typeof v === 'number'
              ? v
              : (v as { Counts: number[] }).Counts.reduce((x, y) => x + y, 0))
          );
        }, 0);
    const eligible = routeTable.filter((c) => !c.id.startsWith('health.'));
    expect(total('api.slo.requests', () => true)).toBe(eligible.length * CALLERS.length);
    // Not every contract declares a rate class (the default applies).
    const rate = (c: object) => (c as { rateLimit?: string }).rateLimit;
    const llm = eligible.filter((c) => rate(c) === 'llm').length;
    const timed = eligible.filter((c) => rate(c) !== 'upload').length;
    expect(llm).toBeGreaterThan(0);
    expect(total('api.slo.duration', (d) => d['latency_class'] === 'llm')).toBe(
      llm * CALLERS.length,
    );
    expect(total('api.slo.duration', () => true)).toBe(timed * CALLERS.length);
    // The request counter also carries the total as a rollup dimension set.
    const doc = docs.find((d) => 'api.slo.requests' in d) as
      { _aws: { CloudWatchMetrics: { Dimensions: string[][] }[] } } | undefined;
    expect(doc?._aws.CloudWatchMetrics[0]?.Dimensions).toEqual([['status_class'], []]);
  });

  it('a path no contract matches counts as unmatched, with its status class', async () => {
    docs = [];
    const res = await app.inject({ method: 'GET', url: `/v1/users/${USER_A}/secret` });
    expect(res.statusCode).toBe(404);
    await meters.forceFlush();
    // Not an API call for the SLOs.
    expect(docs.filter((d) => 'api.slo.requests' in d || 'api.slo.duration' in d)).toEqual([]);
    const unmatched = docs.filter((d) => 'http.server.requests' in d);
    expect(unmatched).toEqual([
      expect.objectContaining({
        route: 'unmatched',
        method: 'GET',
        status_class: '4xx',
        'http.server.requests': 1,
      }),
    ]);
    expect(JSON.stringify(docs)).not.toContain(USER_A);
  });

  it('the SLO instruments publish the dimension sets the alarms read (T-718 §5)', () => {
    for (const name of ['api.slo.requests', 'api.slo.duration'])
      expect(metricDimensionSets(name), name).toEqual(EMF_DIMENSION_SETS[name]);
  });
});
