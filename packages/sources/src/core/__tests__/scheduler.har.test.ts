/**
 * Recorded-HTTP (HAR) tests for the connector framework and scheduler (T-301).
 * Every job record leaving the framework carries its source's terms flags (AC 3).
 */
import { TermsFlagsSchema } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { ConnectorRegistry, type BoardRef, type JobRecord } from '../connector.js';
import { createDiscoveryRuntime } from '../runtime.js';
import {
  nextCheckDelayMs,
  runDiscoveryTick,
  type BoardOutcome,
  type BoardStore,
  type JobSink,
} from '../scheduler.js';
import { tableResolver, UA } from './fakes.js';
import { fixtureConnector } from './fixture-connector.js';
import { harTransport, loadHar } from './har.js';

const HAR = loadHar(new URL('./fixtures/fixture-board.har.json', import.meta.url));

function board(slug: string, ats = 'fixture', etag: string | null = null): BoardRef {
  return {
    id: `00000000-0000-4000-8000-00000000000${String(slug.length)}`,
    ats,
    slug,
    url: null,
    etag,
  };
}

function memoryStore(boards: BoardRef[]): BoardStore & { outcomes: Map<string, BoardOutcome> } {
  const outcomes = new Map<string, BoardOutcome>();
  return {
    outcomes,
    claimDue: (limit) => Promise.resolve(boards.slice(0, limit)),
    record: (b, outcome) => {
      outcomes.set(b.slug, outcome);
      return Promise.resolve();
    },
  };
}

function memorySink(): JobSink & { jobs: JobRecord[] } {
  const jobs: JobRecord[] = [];
  return {
    jobs,
    upsert: (_b, js) => {
      jobs.push(...js);
      return Promise.resolve();
    },
  };
}

function runtime() {
  const transport = harTransport(HAR);
  const rt = createDiscoveryRuntime({
    userAgent: UA,
    transport,
    resolve: tableResolver(),
    hostPolicy: { maxConcurrent: 2, minIntervalMs: 0 },
  });
  return { ...rt, transport };
}

describe('discovery tick against recorded HTTP', () => {
  it('lists, normalizes and stamps terms flags on every job', async () => {
    const rt = runtime();
    const store = memoryStore([board('acme')]);
    const sink = memorySink();
    const registry = new ConnectorRegistry([fixtureConnector()]);
    const summary = await runDiscoveryTick({ store, registry, sink, ...rt });
    expect(summary).toMatchObject({ boards: 1, ok: 1, jobs: 2, failed: 0 });
    expect(store.outcomes.get('acme')).toMatchObject({ status: 'ok', etag: '"rev-1"', jobs: 2 });
    expect(sink.jobs.map((j) => j.title)).toEqual(['Backend Engineer', 'Data Analyst']);
    for (const job of sink.jobs) {
      expect(TermsFlagsSchema.parse(job.termsFlags).source).toBe('fixture_ats');
      expect(job.sourceKey).toBe('fixture_ats');
    }
    expect(sink.jobs[0]?.remoteType).toBe('remote');
  });

  it('sends the stored ETag and records not_modified on 304', async () => {
    const rt = runtime();
    const store = memoryStore([board('acme', 'fixture', '"rev-1"')]);
    const sink = memorySink();
    const summary = await runDiscoveryTick({
      store,
      registry: new ConnectorRegistry([fixtureConnector()]),
      sink,
      ...rt,
    });
    expect(summary.notModified).toBe(1);
    expect(sink.jobs).toHaveLength(0);
    expect(rt.transport.requests[0]?.headers['if-none-match']).toBe('"rev-1"');
  });

  // T-822: one posting that cannot be stored is set aside; it no longer fails its board (F-47).
  it('a connector producing one invalid job sets it aside, stores nothing and leaks no content', async () => {
    const rt = runtime();
    const store = memoryStore([board('broken')]);
    const sink = memorySink();
    await runDiscoveryTick({
      store,
      registry: new ConnectorRegistry([fixtureConnector()]),
      sink,
      ...rt,
    });
    expect(sink.jobs).toHaveLength(0);
    const outcome = store.outcomes.get('broken');
    expect(outcome).toMatchObject({ status: 'ok', jobs: 0, quarantined: 1 });
    expect(JSON.stringify(outcome)).not.toMatch(/http|title|Engineer/iu);
  });

  it('crawl-mode connectors obey robots.txt before fetching', async () => {
    const rt = runtime();
    const store = memoryStore([board('acme', 'crawl')]);
    await runDiscoveryTick({
      store,
      registry: new ConnectorRegistry([fixtureConnector('crawl', 'crawl')]),
      sink: memorySink(),
      ...rt,
    });
    // T-950 §D5: a refusal pauses the board (it is not a failure); the page is not the site root.
    expect(store.outcomes.get('acme')).toEqual({
      status: 'paused',
      reason: 'robots_disallowed',
      hostWide: false,
    });
    expect(rt.transport.requests.map((r) => r.url.pathname)).toEqual(['/robots.txt']);
  });

  it('boards with no connector are recorded as unsupported', async () => {
    const rt = runtime();
    const store = memoryStore([board('acme', 'workday')]);
    const summary = await runDiscoveryTick({
      store,
      registry: new ConnectorRegistry([fixtureConnector()]),
      sink: memorySink(),
      ...rt,
    });
    expect(summary.unsupported).toBe(1);
    expect(rt.transport.requests).toHaveLength(0);
  });
});

describe('registry', () => {
  it('refuses a connector whose terms flags are invalid or name another source', () => {
    const c = fixtureConnector();
    expect(
      () =>
        new ConnectorRegistry([
          { ...c, source: { ...c.source, terms: { ...c.source.terms, source: 'other' } } },
        ]),
    ).toThrow(/name source other/);
    expect(
      () =>
        new ConnectorRegistry([
          { ...c, source: { ...c.source, terms: { ...c.source.terms, rawRetentionDays: 9999 } } },
        ]),
    ).toThrow();
    expect(
      () => new ConnectorRegistry([{ ...c, source: { ...c.source, licenceNote: ' ' } }]),
    ).toThrow(/licence note/);
    expect(() => new ConnectorRegistry([c, fixtureConnector()])).toThrow(/duplicate/);
  });
});

describe('board backoff', () => {
  it('refreshes hourly when healthy and backs off to at most a week', () => {
    expect(nextCheckDelayMs(0)).toBe(3_600_000);
    expect(nextCheckDelayMs(1)).toBe(7_200_000);
    expect(nextCheckDelayMs(50)).toBe(7 * 24 * 3_600_000);
  });
});
