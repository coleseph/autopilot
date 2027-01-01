/**
 * Recorded-HTTP (HAR) tests for the SmartRecruiters, Recruitee and Workable connectors (T-303).
 * The recordings are synthetic, built from the documented response shapes (docs/plan/02 R-1).
 */
import { describe, expect, it } from 'vitest';
import { discoveryClient, type BoardRef, type JobRecord } from '../../core/connector.js';
import { createDiscoveryRuntime } from '../../core/runtime.js';
import {
  runDiscoveryTick,
  type BoardOutcome,
  type BoardStore,
  type JobSink,
} from '../../core/scheduler.js';
import { tableResolver, UA } from '../../core/__tests__/fakes.js';
import { harTransport, loadHar } from '../../core/__tests__/har.js';
import {
  boardConnectors,
  recruiteeConnector,
  smartrecruitersConnector,
  workableConnector,
} from '../index.js';

function board(ats: string, slug: string, etag: string | null = null): BoardRef {
  return { id: '00000000-0000-4000-8000-000000000001', ats, slug, url: null, etag };
}

function runtime(name: string, dnsTable: Record<string, string[]> = {}) {
  const transport = harTransport(loadHar(new URL(`./fixtures/${name}.har.json`, import.meta.url)));
  const rt = createDiscoveryRuntime({
    userAgent: UA,
    transport,
    resolve: tableResolver(dnsTable),
    hostPolicy: { maxConcurrent: 2, minIntervalMs: 0 },
  });
  return { ...rt, transport, client: discoveryClient(rt.fetcher, 'api', rt.robots) };
}

async function tick(name: string, b: BoardRef) {
  const rt = runtime(name);
  const outcomes: BoardOutcome[] = [];
  const jobs: JobRecord[] = [];
  const store: BoardStore = {
    claimDue: () => Promise.resolve([b]),
    record: (_b, o) => {
      outcomes.push(o);
      return Promise.resolve();
    },
  };
  const sink: JobSink = {
    upsert: (_b, js) => {
      jobs.push(...js);
      return Promise.resolve();
    },
  };
  await runDiscoveryTick({ store, registry: boardConnectors(), sink, ...rt });
  return { outcomes, jobs };
}

describe('SmartRecruiters', () => {
  it('lists, normalizes and queues the description detail (AC 1)', async () => {
    const { outcomes, jobs } = await tick('smartrecruiters', board('smartrecruiters', 'acme'));
    // T-821: the tick stores from the list; the text comes with the detail (detail.har.test.ts).
    expect(outcomes).toMatchObject([{ status: 'ok', etag: null, jobs: 2, details: 2 }]);
    const [ae, support] = jobs;
    expect(ae).toMatchObject({
      externalId: '743000000000001',
      canonicalUrl: 'https://jobs.smartrecruiters.com/acme/743000000000001',
      title: 'Account Executive',
      location: 'Berlin, DE',
      sourceKey: 'smartrecruiters_api',
      detailAdds: ['text'],
    });
    // Text that only the detail has is absent, never an empty string.
    expect(ae?.descriptionText).toBeUndefined();
    expect(support).toMatchObject({
      title: 'Remote Support Lead',
      remoteType: 'remote',
      location: 'Lisbon, PT',
    });
    expect(support?.descriptionText).toBeUndefined();
  });

  it('walks every page of a large board', async () => {
    const { client } = runtime('smartrecruiters');
    const listed = await smartrecruitersConnector.list(board('smartrecruiters', 'big'), client);
    expect(listed.postings).toHaveLength(103);
    expect(new Set(listed.postings.map((p) => p.externalId)).size).toBe(103);
  });

  it('treats an unknown company (200 with zero results) as an empty board', async () => {
    const { outcomes, jobs } = await tick('smartrecruiters', board('smartrecruiters', 'ghost'));
    expect(jobs).toHaveLength(0);
    expect(outcomes).toMatchObject([{ status: 'ok', etag: null, jobs: 0 }]);
  });
});

describe('Recruitee', () => {
  it('normalizes offers, keeping pay with its period (AC 1)', async () => {
    const { outcomes, jobs } = await tick('recruitee', board('recruitee', 'acme'));
    expect(outcomes).toMatchObject([{ status: 'ok', etag: '"rc-1"', jobs: 2 }]);
    const [fe, barista] = jobs;
    expect(fe).toMatchObject({
      externalId: '55001',
      canonicalUrl: 'https://acme.recruitee.com/o/frontend-engineer',
      applyUrl: 'https://acme.recruitee.com/o/frontend-engineer/c/new',
      location: 'Amsterdam, Netherlands',
      remoteType: 'hybrid',
      compMin: 70000,
      compMax: 90000,
      compCurrency: 'EUR',
      descriptionText: 'Build UI.\n\nReact.',
    });
    expect(barista).toMatchObject({ compMin: 14, compMax: 16, payPeriod: 'hour' }); // T-830 AC 2
  });

  it('an unknown company (DNS has no answer) is reported as unknown_company', async () => {
    const rt = runtime('recruitee', { 'nosuch.recruitee.com': [] });
    await expect(
      recruiteeConnector.list(board('recruitee', 'nosuch'), rt.client),
    ).rejects.toMatchObject({ code: 'unknown_company' });
    expect(rt.transport.requests).toHaveLength(0);
  });

  it('a slug that is not a single host label never reaches the network', async () => {
    const rt = runtime('recruitee');
    for (const slug of ['evil.com/x', 'a.b', '-x', 'x'.repeat(64)]) {
      await expect(
        recruiteeConnector.list(board('recruitee', slug), rt.client),
      ).rejects.toMatchObject({
        code: 'bad_slug',
      });
    }
    expect(rt.transport.requests).toHaveLength(0);
  });
});

describe('Workable', () => {
  it('normalizes widget jobs (AC 1)', async () => {
    const { outcomes, jobs } = await tick('workable', board('workable', 'acme'));
    expect(outcomes).toMatchObject([{ status: 'ok', etag: null, jobs: 2 }]);
    const [ml, office] = jobs;
    expect(ml).toMatchObject({
      externalId: 'ABC123DEF4',
      canonicalUrl: 'https://apply.workable.com/j/ABC123DEF4',
      applyUrl: 'https://apply.workable.com/j/ABC123DEF4/apply',
      location: 'Boston, Massachusetts, United States',
      remoteType: 'remote',
      descriptionText: 'Train & ship models.',
    });
    expect(ml?.postedAt?.toISOString()).toBe('2026-12-05T00:00:00.000Z');
    expect(office).toMatchObject({ location: 'Denver, United States' });
    expect(office?.remoteType).toBeUndefined();
  });

  it('an unknown account (404) is reported as unknown_company', async () => {
    const { client } = runtime('workable');
    await expect(workableConnector.list(board('workable', 'ghost'), client)).rejects.toMatchObject({
      code: 'unknown_company',
    });
  });
});
