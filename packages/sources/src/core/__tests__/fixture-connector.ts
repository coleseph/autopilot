/** A test-only connector for a synthetic ATS, used to exercise the framework (T-301). */
import type { SourceConnector } from '../connector.js';

interface FixtureJob {
  id: string;
  title: string;
  url: string;
  location?: string;
  remote?: boolean;
}

export function fixtureConnector(mode: 'api' | 'crawl' = 'api', ats = 'fixture'): SourceConnector {
  const key = mode === 'api' ? 'fixture_ats' : 'fixture_crawl';
  return {
    ats,
    mode,
    source: {
      key,
      name: 'Fixture ATS',
      licenceNote: 'Synthetic test source.',
      terms: {
        v: 1,
        source: key,
        access: mode === 'api' ? 'public_api' : 'crawl',
        automatedApply: 'allowed',
        attributionRequired: false,
        rawRetentionDays: 90,
        reviewedAt: '2026-12-19',
      },
    },
    async list(board, client, signal) {
      const base =
        mode === 'api'
          ? `https://board.fixture-ats.test/api/${board.slug}/jobs`
          : `https://careers.fixture-co.test/jobs/${board.slug}`;
      const res = await client.fetch(
        { url: base, ...(board.etag === null ? {} : { etag: board.etag }) },
        signal,
      );
      if (res.notModified) return { notModified: true, postings: [] };
      const parsed = JSON.parse(res.body.toString('utf8')) as { jobs: FixtureJob[] };
      return {
        notModified: false,
        postings: parsed.jobs.map((j) => ({ externalId: j.id, url: j.url, payload: j })),
        ...(res.etag === undefined ? {} : { etag: res.etag }),
      };
    },
    normalize(posting) {
      const j = posting.payload as FixtureJob;
      return {
        externalId: j.id,
        canonicalUrl: j.url,
        title: j.title,
        ...(j.location === undefined ? {} : { location: j.location }),
        ...(j.remote === undefined ? {} : { remoteType: j.remote ? 'remote' : 'onsite' }),
      };
    },
  };
}
