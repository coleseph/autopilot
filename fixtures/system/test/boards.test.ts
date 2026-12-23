import {
  ashbyConnector,
  greenhouseConnector,
  leverConnector,
  type SourceConnector,
} from '@autopilot/sources';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startSystemFixtures, type FixturePosting, type SystemFixtures } from '../src/index.js';
import { board, discovery } from './helpers.js';

let fx: SystemFixtures;
beforeEach(async () => {
  fx = await startSystemFixtures();
});
afterEach(async () => {
  await fx.close();
});

const posting = (id: string, extra: Partial<FixturePosting> = {}): FixturePosting => ({
  id,
  title: `Backend Engineer ${id}`,
  location: 'Remote, US',
  workplace: 'remote',
  description: 'Build & run services.\n\nGo or TypeScript, Postgres.',
  applyUrl: `http://127.0.0.1:4010/greenhouse/fixtureco/jobs/${id}`,
  postedAt: '2026-12-10T12:00:00Z',
  salary: { min: 150_000, max: 190_000, currency: 'USD' },
  ...extra,
});

async function listAndNormalize(connector: SourceConnector, slug: string) {
  const { client } = discovery(fx.origin);
  const list = await connector.list(board(connector.ats, slug), client);
  return {
    list,
    jobs: list.postings.map((p) => connector.normalize(p, board(connector.ats, slug))),
  };
}

describe('board APIs through the connectors', () => {
  it('Greenhouse: the list, the detail with questions, and the form schema parse', async () => {
    fx.boards.set('greenhouse', 'acme', [posting('4001'), posting('4002')]);
    const { client } = discovery(fx.origin);
    const list = await greenhouseConnector.list(board('greenhouse', 'acme'), client);
    expect(list.postings.map((p) => p.externalId)).toEqual(['4001', '4002']);
    const first = list.postings[0];
    if (first === undefined) throw new Error('no postings');
    const detail = await greenhouseConnector.fetchDetail?.(first, client);
    if (detail === undefined) throw new Error('no detail');
    const job = greenhouseConnector.normalize(detail, board('greenhouse', 'acme'));
    expect(job).toMatchObject({
      externalId: '4001',
      title: 'Backend Engineer 4001',
      applyUrl: 'http://127.0.0.1:4010/greenhouse/fixtureco/jobs/4001',
      compMin: 150_000,
      compMax: 190_000,
      compCurrency: 'USD',
      remoteType: 'remote',
    });
    expect(job.descriptionText).toContain('Build & run services.');
    expect(job.descriptionText).toContain('Go or TypeScript, Postgres.');
    const schema = greenhouseConnector.formSchema?.(detail);
    expect(schema?.fields.map((f) => f.name)).toEqual([
      'first_name',
      'last_name',
      'email',
      'resume',
    ]);
  });

  it('Lever: the list parses with its apply URL, location and salary', async () => {
    fx.boards.set('lever', 'acme', [posting('8f0c1a2e-0001')]);
    const { jobs } = await listAndNormalize(leverConnector, 'acme');
    expect(jobs).toMatchObject([
      {
        externalId: '8f0c1a2e-0001',
        applyUrl: 'http://127.0.0.1:4010/greenhouse/fixtureco/jobs/8f0c1a2e-0001',
        remoteType: 'remote',
        location: 'Remote, US',
        compMin: 150_000,
        compCurrency: 'USD',
      },
    ]);
  });

  it('Ashby: the list parses with its apply URL and annual salary', async () => {
    fx.boards.set('ashby', 'acme', [posting('b7d3-0001', { workplace: 'hybrid' })]);
    const { jobs } = await listAndNormalize(ashbyConnector, 'acme');
    expect(jobs).toMatchObject([
      { externalId: 'b7d3-0001', remoteType: 'hybrid', compMax: 190_000, compCurrency: 'USD' },
    ]);
  });

  it('removing a posting drops it from the next listing (the closure step)', async () => {
    fx.boards.set('greenhouse', 'acme', [posting('4001'), posting('4002')]);
    fx.boards.remove('greenhouse', 'acme', '4001');
    const { list } = await listAndNormalize(greenhouseConnector, 'acme');
    expect(list.postings.map((p) => p.externalId)).toEqual(['4002']);
    // The detail of a removed posting is a 404, which the connector reads as "closed".
    const { client } = discovery(fx.origin);
    const gone = { externalId: '4001', url: 'x', payload: { slug: 'acme', job: { id: '4001' } } };
    expect(await greenhouseConnector.fetchDetail?.(gone, client)).toBe(gone);
  });

  it('answers a conditional list with 304 until the board changes', async () => {
    fx.boards.set('lever', 'acme', [posting('a1')]);
    const { client } = discovery(fx.origin);
    const first = await leverConnector.list(board('lever', 'acme'), client);
    expect(first.etag).toBeDefined();
    const same = await leverConnector.list(board('lever', 'acme', first.etag ?? null), client);
    expect(same.notModified).toBe(true);
    fx.boards.set('lever', 'acme', [posting('a1'), posting('a2')]);
    const changed = await leverConnector.list(board('lever', 'acme', first.etag ?? null), client);
    expect(changed.notModified).toBe(false);
    expect(changed.postings).toHaveLength(2);
  });

  it('an unknown board is a 404 the connector reports by status', async () => {
    await expect(listAndNormalize(greenhouseConnector, 'nobody')).rejects.toMatchObject({
      code: 'http_404',
    });
    fx.boards.set('ashby', 'acme', []);
    fx.boards.dropBoard('ashby', 'acme');
    await expect(listAndNormalize(ashbyConnector, 'acme')).rejects.toMatchObject({
      code: 'http_404',
    });
  });

  it('serves robots.txt allowing everything on each board host', async () => {
    const { rt } = discovery(fx.origin);
    for (const url of [
      'https://boards-api.greenhouse.io/v1/boards/acme/jobs',
      'https://api.lever.co/v0/postings/acme',
      'https://api.ashbyhq.com/posting-api/job-board/acme',
    ])
      expect(await rt.robots.isAllowed(new URL(url))).toBe(true);
    expect([...fx.served.keys()].sort()).toEqual([
      'api.ashbyhq.com',
      'api.lever.co',
      'boards-api.greenhouse.io',
    ]);
    expect(fx.requests.filter((r) => r.path === '/robots.txt')).toHaveLength(3);
  });

  it('refuses an apply URL that is not a fixture host, and bad ids and tokens', () => {
    expect(() => {
      fx.boards.set('greenhouse', 'acme', [
        posting('4001', { applyUrl: 'https://boards.greenhouse.io/acme/jobs/4001' }),
      ]);
    }).toThrow(/fixture/);
    expect(() => {
      fx.boards.set('greenhouse', '../x', []);
    }).toThrow();
    expect(() => {
      fx.boards.set('greenhouse', 'acme', [posting('abc')]);
    }).toThrow(/digits/);
    expect(() => {
      fx.boards.set('lever', 'acme', [posting('a1'), posting('a1')]);
    }).toThrow(/repeated/);
    expect(() => {
      fx.boards.remove('lever', 'ghost', 'a1');
    }).toThrow();
  });
});
