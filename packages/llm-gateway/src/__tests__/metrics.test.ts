/**
 * T-718 section 3.3: every gateway call is counted by model family and a closed outcome, and
 * timed. The full model id, the route input and the user never become attributes.
 */
import { allowAllConsent } from '../testing.js';
import {
  EmfMetricExporter,
  initMetrics,
  metricDimensionSets,
  type MetricsHandle,
} from '@autopilot/observability';
import { EMF_DIMENSION_SETS } from '@autopilot/observability/alert-rules';
import { afterEach, beforeEach, describe, expect, it as vitestIt } from 'vitest';
import { createGateway } from '../gateway.js';
import { createMemoryLedger } from '../ledger.js';
import { modelFamily } from '../metrics.js';
import { fakeTransport, reply, userRoute, USER_A } from './support.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
type Doc = Record<string, unknown>;

describe('gateway call metrics (T-718 3.3)', () => {
  let docs: Doc[];
  let meters: MetricsHandle;

  beforeEach(() => {
    docs = [];
    meters = initMetrics({
      mode: 'emf',
      service: 'workers',
      intervalMs: 3_600_000,
      exporter: new EmfMetricExporter({ write: (l) => docs.push(JSON.parse(l) as Doc) }),
    });
  });
  afterEach(async () => {
    await meters.shutdown();
  });

  const calls = () => docs.filter((d) => 'llm.calls' in d);

  it('counts ok, refused and budget-refused calls and times each', async () => {
    const answers = [reply({ answer: 'a' }), reply({}, { stopReason: 'refusal' })];
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: fakeTransport(() => answers.shift() ?? reply({ answer: 'a' })),
      ledger: createMemoryLedger(),
      limits: { userDailyMicros: 1e12, routeDailyMicros: {}, defaultRouteDailyMicros: 1e12 },
    });
    await gateway.run(userRoute, { userId: USER_A }, { question: 'q', facts: [] });
    await expect(
      gateway.run(userRoute, { userId: USER_A }, { question: 'q2', facts: [] }),
    ).rejects.toMatchObject({ code: 'refused' });
    const poor = createGateway({
      consent: allowAllConsent(),
      transport: fakeTransport(() => reply({ answer: 'a' })),
      ledger: createMemoryLedger(),
      limits: { userDailyMicros: 1, routeDailyMicros: {}, defaultRouteDailyMicros: 1e12 },
    });
    await expect(
      poor.run(userRoute, { userId: USER_A }, { question: 'q3', facts: [] }),
    ).rejects.toMatchObject({ code: 'over_budget' });
    await meters.forceFlush();

    const family = modelFamily(userRoute.model);
    const byOutcome = Object.fromEntries(calls().map((d) => [String(d.outcome), d['llm.calls']]));
    expect(byOutcome).toEqual({ ok: 1, refused: 1, budget_refused: 1 });
    for (const d of calls()) {
      expect(d.model).toBe(family);
      expect(Object.keys(d).sort()).toEqual(['_aws', 'llm.calls', 'model', 'outcome']);
    }
    const durations = docs.filter((d) => 'llm.call.duration' in d);
    expect(durations).toHaveLength(1);
    expect(JSON.stringify(docs)).not.toContain(USER_A);
    expect(JSON.stringify(docs)).not.toContain(userRoute.model);
  });

  it('llm.calls publishes the dimension sets the alarms read (T-718 §5)', () => {
    expect(metricDimensionSets('llm.calls')).toEqual(EMF_DIMENSION_SETS['llm.calls']);
    const start = 'start.model_refused';
    expect(metricDimensionSets(start)).toEqual(EMF_DIMENSION_SETS[start]);
  });

  it('maps model ids to their family only', () => {
    expect(modelFamily('claude-sonnet-5-5')).toBe('sonnet');
    expect(modelFamily('claude-opus-5-5')).toBe('opus');
  });
});
