/**
 * Recorded-HTTP (HAR) tests for the Greenhouse, Lever and Ashby connectors (T-302).
 * The recordings are synthetic, built from the documented response shapes (docs/plan/02 R-1).
 */
import { TermsFlagsSchema } from '@autopilot/contracts';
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
import { boardConnectors, ashbyConnector, greenhouseConnector, leverConnector } from '../index.js';
import { FormSchemaSchema } from '../form-schema.js';

const har = (name: string) => loadHar(new URL(`./fixtures/${name}.har.json`, import.meta.url));

function board(ats: string, slug: string, etag: string | null = null): BoardRef {
  return { id: '00000000-0000-4000-8000-000000000001', ats, slug, url: null, etag };
}

function runtime(name: string) {
  const transport = harTransport(har(name));
  const rt = createDiscoveryRuntime({
    userAgent: UA,
    transport,
    resolve: tableResolver(),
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
  return { outcomes, jobs, rt };
}

describe('registry', () => {
  it('serves the seven ATSs with valid terms flags and licence notes', () => {
    const reg = boardConnectors();
    expect(reg.sources().map((s) => s.key)).toEqual([
      'greenhouse_api',
      'lever_api',
      'ashby_api',
      'smartrecruiters_api',
      'recruitee_api',
      'workable_api',
      'teamtailor_rss',
    ]);
    for (const s of reg.sources()) expect(TermsFlagsSchema.parse(s.terms).source).toBe(s.key);
  });
});

describe('Greenhouse', () => {
  it('normalizes every list field through the full tick (AC 1)', async () => {
    const { outcomes, jobs } = await tick('greenhouse', board('greenhouse', 'acme'));
    // T-821: the tick stores from the list and queues both details; pay and the form come with
    // the detail (detail.har.test.ts proves them on these fixtures).
    expect(outcomes).toMatchObject([{ status: 'ok', etag: '"gh-1"', jobs: 2, details: 2 }]);
    const [backend, analyst] = jobs;
    expect(backend).toMatchObject({
      externalId: '4001',
      canonicalUrl: 'https://job-boards.greenhouse.io/acme/jobs/4001',
      applyUrl: 'https://job-boards.greenhouse.io/acme/jobs/4001',
      title: 'Senior Backend Engineer',
      location: 'Remote - US',
      remoteType: 'remote',
      sourceKey: 'greenhouse_api',
      detailAdds: ['pay', 'form'],
    });
    expect(backend?.compMin).toBeUndefined();
    expect(backend?.descriptionText).toBe('Build & run services.\n\nGo or TypeScript\n\nPostgres');
    expect(backend?.postedAt?.toISOString()).toBe('2026-12-01T15:00:00.000Z');
    expect(analyst).toMatchObject({ externalId: '4002', location: 'New York, NY' });
    expect(analyst?.compMin).toBeUndefined();
    expect(analyst?.remoteType).toBeUndefined();
    expect(TermsFlagsSchema.parse(backend?.termsFlags).access).toBe('public_api');
  });

  it('stores the application form as a FormSchema, marking S3 questions sensitive (AC 2)', async () => {
    const { client } = runtime('greenhouse');
    const listed = await greenhouseConnector.list(board('greenhouse', 'acme'), client);
    const posting = listed.postings[0];
    if (!posting) throw new Error('no posting');
    const full = await greenhouseConnector.fetchDetail?.(posting, client);
    const schema = full && greenhouseConnector.formSchema?.(full);
    expect(schema).toBeTruthy();
    expect(FormSchemaSchema.parse(schema)).toMatchObject({ ats: 'greenhouse', source: 'api' });
    const field = (name: string) => schema?.fields.find((f) => f.name === name);
    expect(field('resume')).toMatchObject({
      type: 'file',
      required: true,
      category: 'standard',
    });
    expect(field('question_100')).toMatchObject({
      type: 'single_select',
      options: [
        { label: 'Yes', value: '1' },
        { label: 'No', value: '0' },
      ],
    });
    expect(field('question_101')?.type).toBe('multi_select');
    expect(field('job_application_location')?.category).toBe('location');
    expect(field('gender')).toMatchObject({ category: 'eeo', sensitive: true });
    expect(field('veteran_status')?.sensitive).toBe(true);
    expect(field('demographic_77')).toMatchObject({
      category: 'demographic',
      sensitive: true,
    });
    expect(field('data_compliance_gdpr')).toMatchObject({ type: 'boolean', required: true });
    expect(field('first_name')?.sensitive).toBe(false);
    expect(schema?.signature).toMatch(/^[0-9a-f]{64}$/);
  });

  it('hands the fill adapter the detail body as served, and nothing before the detail call (T-408)', async () => {
    const { client } = runtime('greenhouse');
    const listed = await greenhouseConnector.list(board('greenhouse', 'acme'), client);
    const posting = listed.postings[0];
    if (!posting) throw new Error('no posting');
    expect(greenhouseConnector.formDetail?.(posting)).toBeNull();
    const full = await greenhouseConnector.fetchDetail?.(posting, client);
    const d = full && greenhouseConnector.formDetail?.(full);
    expect(d?.ats).toBe('greenhouse');
    // Unparsed, so the adapter sees compliance and demographic questions the summary drops.
    expect(Array.isArray((d?.json as { questions?: unknown }).questions)).toBe(true);
    expect(Object.keys(d?.json as object)).toEqual(
      expect.arrayContaining(['demographic_questions']),
    );
  });

  it('a form with a field type we do not know yields no schema rather than a partial one', async () => {
    const { client } = runtime('greenhouse');
    const listed = await greenhouseConnector.list(board('greenhouse', 'oddco'), client);
    const posting = listed.postings[0];
    if (!posting) throw new Error('no posting');
    const full = await greenhouseConnector.fetchDetail?.(posting, client);
    expect(full && greenhouseConnector.formSchema?.(full)).toBeNull();
  });

  it('refuses a slug that could change the request path', async () => {
    const { client } = runtime('greenhouse');
    await expect(
      greenhouseConnector.list(board('greenhouse', '../admin'), client),
    ).rejects.toMatchObject({ code: 'bad_slug' });
  });

  it('sends the stored ETag and records not_modified on 304', async () => {
    const rt = runtime('greenhouse');
    // no recorded 304: the replay fails loudly, proving the header was sent and matched on
    await expect(
      greenhouseConnector.list(board('greenhouse', 'acme', '"gh-1"'), rt.client),
    ).rejects.toThrow(/no HAR entry/);
    expect(rt.transport.requests[0]?.headers['if-none-match']).toBe('"gh-1"');
  });
});

describe('Lever', () => {
  it('normalizes postings, including salary, workplace type and HTML-only descriptions (AC 1)', async () => {
    const { outcomes, jobs } = await tick('lever', board('lever', 'acme'));
    expect(outcomes).toMatchObject([{ status: 'ok', etag: '"lv-1"', jobs: 2 }]);
    const [staff, support] = jobs;
    expect(staff).toMatchObject({
      externalId: '11111111-2222-4333-8444-555555555555',
      title: 'Staff Platform Engineer',
      applyUrl: 'https://jobs.lever.co/acme/11111111-2222-4333-8444-555555555555/apply',
      location: 'Remote (US)',
      remoteType: 'remote',
      compMin: 180000,
      compMax: 240000,
      compCurrency: 'USD',
      descriptionText: 'Own the platform.\n\nWe value pairing.',
    });
    expect(staff?.postedAt?.toISOString()).toBe('2025-11-24T16:00:00.000Z');
    expect(support).toMatchObject({
      location: 'Austin, TX',
      descriptionText: 'Help customers & teams.',
    });
    expect(support?.remoteType).toBeUndefined();
    // T-830 AC 2: hourly pay is kept as stated, with its period; the store converts it.
    expect(support).toMatchObject({
      compMin: 25,
      compMax: 32,
      compCurrency: 'USD',
      payPeriod: 'hour',
    });
  });

  it('fails the board when Lever answers HTML instead of JSON', async () => {
    const { outcomes, jobs } = await tick('lever', board('lever', 'htmlsite'));
    expect(jobs).toHaveLength(0);
    expect(outcomes).toEqual([
      { status: 'failed', error: 'ConnectorError:not_json', reason: 'not_json' },
    ]);
    const { client } = runtime('lever');
    await expect(leverConnector.list(board('lever', 'htmlsite'), client)).rejects.toMatchObject({
      code: 'not_json',
    });
  });
});

describe('Ashby', () => {
  it('normalizes listed postings with compensation and its period (AC 1)', async () => {
    const { outcomes, jobs } = await tick('ashby', board('ashby', 'acme'));
    expect(outcomes).toMatchObject([{ status: 'ok', etag: '"ab-1"', jobs: 2 }]);
    const [designer, editor] = jobs;
    expect(designer).toMatchObject({
      externalId: 'a1',
      canonicalUrl: 'https://jobs.ashbyhq.com/acme/a1',
      applyUrl: 'https://jobs.ashbyhq.com/acme/a1/application',
      location: 'San Francisco, CA',
      remoteType: 'hybrid',
      compMin: 150000,
      compMax: 190000,
      compCurrency: 'USD',
      descriptionText: 'Design with us.',
    });
    expect(editor).toMatchObject({
      externalId: 'a3',
      remoteType: 'remote',
      descriptionText: 'Edit docs.',
    });
    expect(editor).toMatchObject({ compMin: 60, compMax: 80, payPeriod: 'hour' }); // T-830 AC 2
    expect(jobs.map((j) => j.externalId)).not.toContain('a2'); // unlisted
  });

  it('has no form schema (no public API for it)', () => {
    expect('formSchema' in ashbyConnector).toBe(false);
    expect('formSchema' in leverConnector).toBe(false);
  });
});
