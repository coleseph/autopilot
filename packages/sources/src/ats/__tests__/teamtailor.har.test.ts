/**
 * Recorded-HTTP tests for the Teamtailor job feed connector (T-973): the shared connector contract
 * (list, normalize to a valid job record, terms flags and note in the registry) on a synthetic
 * recording built from the feed's documented shape. No test makes a live request.
 */
import { TermsFlagsSchema } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import {
  ConnectorRegistry,
  discoveryClient,
  NormalizedJobSchema,
  type BoardRef,
  type JobRecord,
} from '../../core/connector.js';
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
  BOARD_CONNECTORS,
  readingNoteOf,
  teamtailorConnector,
  TEAMTAILOR_PAGE_SIZE,
  TEAMTAILOR_TERMS_READ_ON,
} from '../index.js';

function board(slug: string): BoardRef {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    ats: 'teamtailor',
    slug,
    url: null,
    etag: null,
  };
}

function runtime(dnsTable: Record<string, string[]> = {}) {
  const transport = harTransport(
    loadHar(new URL('./fixtures/teamtailor.har.json', import.meta.url)),
  );
  const rt = createDiscoveryRuntime({
    userAgent: UA,
    transport,
    resolve: tableResolver(dnsTable),
    hostPolicy: { maxConcurrent: 2, minIntervalMs: 0 },
  });
  // The registry's own mode: crawl, so robots.txt is asked first.
  return {
    ...rt,
    transport,
    client: discoveryClient(rt.fetcher, teamtailorConnector.mode, rt.robots),
  };
}

/** The reader in a registry of its own: it is not among the crawler's connectors until its own part. */
const registry = () => new ConnectorRegistry([teamtailorConnector]);

async function tick(b: BoardRef) {
  const rt = runtime();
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
  await runDiscoveryTick({ store, registry: registry(), sink, ...rt });
  return { outcomes, jobs, rt };
}

describe('Teamtailor job feed (T-973)', () => {
  it('T-973 AC 2: lists the recorded feed and normalizes each job to a valid record', async () => {
    const { outcomes, jobs, rt } = await tick(board('acme'));
    // Two jobs are stored; the item with no title or link is set aside, not the whole board.
    expect(outcomes).toMatchObject([{ status: 'ok', jobs: 2 }]);
    const [backend, support] = jobs;
    expect(backend).toMatchObject({
      externalId: '87bf4458-c896-4582-b7bd-ebcd2bb5cbcd',
      canonicalUrl: 'https://acme.teamtailor.com/jobs/8909399-backend-engineer-platform',
      title: 'Backend Engineer & Platform',
      location: 'Austin, United States; Denver, United States',
      remoteType: 'hybrid',
      descriptionText: 'Build the platform.\n\nPostgreSQL & Go.',
      sourceKey: 'teamtailor_rss',
    });
    expect(backend?.postedAt?.toISOString()).toBe('2026-12-18T08:13:51.000Z');
    expect(support).toMatchObject({ title: 'Support Lead', remoteType: 'remote' });
    expect(support?.location).toBeUndefined();
    for (const job of jobs) {
      const { termsFlags } = job;
      // Applying stays with the person: only reading was reviewed.
      expect(termsFlags.automatedApply).toBe('manual_only');
    }
    // What `normalize` returns is a valid job by the shared schema, for every posting listed.
    const again = runtime();
    const listed = await teamtailorConnector.list(board('acme'), again.client);
    for (const posting of listed.postings)
      expect(
        NormalizedJobSchema.safeParse(teamtailorConnector.normalize(posting, board('acme')))
          .success,
      ).toBe(true);
    expect(listed.rejected).toHaveLength(1);
    // robots.txt is asked before the feed, and nothing else is requested.
    expect(rt.transport.requests.map((r) => r.url.pathname)).toEqual(['/robots.txt', '/jobs.rss']);
  });

  it('T-973 AC 2: a registry accepts it: valid terms flags, a licence note and its reading note', () => {
    const c = registry().forAts('teamtailor');
    expect(c).toBe(teamtailorConnector);
    expect(TermsFlagsSchema.safeParse(c?.source.terms).success).toBe(true);
    expect(c?.source.licenceNote).toContain('robots.txt');
    const note = readingNoteOf('teamtailor');
    expect(note?.verdict).toBe('read');
    // The flags carry the day the note says the terms were read.
    expect(c?.source.terms.reviewedAt).toBe(note?.termsReadOn);
    expect(TEAMTAILOR_TERMS_READ_ON).toBe(note?.termsReadOn);
    // Not yet read by the crawler: joining the crawler's list is its own part.
    expect(BOARD_CONNECTORS).not.toContain(teamtailorConnector);
  });

  it('walks every page of a larger board and stores a job repeated across pages once', async () => {
    const { client, transport } = runtime();
    const listed = await teamtailorConnector.list(board('big'), client);
    // 50 on the first page, 4 on the second, one of them the first page's last job again.
    expect(listed.postings).toHaveLength(TEAMTAILOR_PAGE_SIZE + 3);
    expect(listed.complete).toBe(true);
    expect(new Set(listed.postings.map((p) => p.externalId)).size).toBe(listed.postings.length);
    expect(transport.requests.map((r) => r.url.search)).toEqual([
      '',
      '?per_page=50&offset=0',
      '?per_page=50&offset=50',
    ]);
  });

  it('an empty feed is an empty board', async () => {
    const { outcomes, jobs } = await tick(board('empty'));
    expect(jobs).toHaveLength(0);
    expect(outcomes).toMatchObject([{ status: 'ok', jobs: 0 }]);
  });

  it('does not read a careers site whose robots.txt disallows the feed', async () => {
    const { client, transport } = runtime();
    await expect(teamtailorConnector.list(board('closed'), client)).rejects.toThrow();
    expect(transport.requests.map((r) => r.url.pathname)).toEqual(['/robots.txt']);
  });

  it('a missing feed and a page that is not a feed fail the board, never an empty listing', async () => {
    const { client } = runtime();
    await expect(teamtailorConnector.list(board('gone'), client)).rejects.toMatchObject({
      code: 'http_404',
    });
    await expect(teamtailorConnector.list(board('page'), client)).rejects.toMatchObject({
      code: 'bad_feed',
    });
  });

  it('an unknown company and a slug that is not one host label never reach a feed', async () => {
    const none = runtime({ 'nosuch.teamtailor.com': [] });
    // In crawl mode a host with no DNS answer has no readable robots.txt, which reads as "not
    // allowed": the board fails and nothing is requested.
    await expect(teamtailorConnector.list(board('nosuch'), none.client)).rejects.toThrow();
    expect(none.transport.requests).toHaveLength(0);
    const rt = runtime();
    for (const slug of ['evil.com/x', 'a.b', '-x', 'x'.repeat(64)])
      await expect(teamtailorConnector.list(board(slug), rt.client)).rejects.toMatchObject({
        code: 'bad_slug',
      });
    expect(rt.transport.requests).toHaveLength(0);
  });

  it('gives the job’s page on the company’s Teamtailor host when the link is elsewhere', () => {
    const url = (link: unknown) =>
      teamtailorConnector.postingUrl?.(
        { externalId: 'x', url: '', payload: { link } },
        board('acme'),
      );
    expect(url('https://careers.acme.example/jobs/8909400-support-lead?utm=1')).toBe(
      'https://acme.teamtailor.com/jobs/8909400-support-lead',
    );
    expect(url('https://careers.acme.example/jobs/8909400')).toBe(
      'https://acme.teamtailor.com/jobs/8909400',
    );
    for (const bad of [
      'http://x.example/jobs/1-a',
      'https://x.example/jobs/../1',
      'https://x.example/',
      7,
    ])
      expect(url(bad)).toBeNull();
  });
});
