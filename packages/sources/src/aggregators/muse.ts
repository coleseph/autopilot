/** The Muse public jobs API (T-305). Terms: link back, no cloning, delete on termination. */
import { z } from 'zod';
import type { BoardRef, DiscoveryClient, ListResult, SourceConnector } from '../core/connector.js';
import { clip, htmlToText, remoteTypeFrom } from './text.js';

const MAX_PAGES = 5;
export const MUSE_SOURCE_KEY = 'the_muse';

const MuseJob = z.object({
  id: z.number().int(),
  name: z.string(),
  publication_date: z.string().optional(),
  contents: z.string().optional(),
  locations: z.array(z.object({ name: z.string() })).optional(),
  company: z.object({ name: z.string() }).optional(),
  refs: z.object({ landing_page: z.string() }),
});
const MusePage = z.object({
  page_count: z.number().int().nonnegative(),
  results: z.array(MuseJob),
});

export const museConnector: SourceConnector = {
  ats: 'the_muse',
  mode: 'api',
  source: {
    key: MUSE_SOURCE_KEY,
    name: 'The Muse',
    licenceNote:
      'The Muse public API: link back to the posting, do not clone the site, delete data on termination of access.',
    terms: {
      v: 1,
      source: MUSE_SOURCE_KEY,
      access: 'public_api',
      automatedApply: 'manual_only',
      attributionRequired: true,
      rawRetentionDays: 30,
      reviewedAt: '2026-12-19',
    },
  },
  async list(board: BoardRef, client: DiscoveryClient, signal?: AbortSignal): Promise<ListResult> {
    // board.slug is a Muse category, or "all".
    const category =
      board.slug === 'all' || !/^[A-Za-z0-9 %&+-]{1,60}$/.test(board.slug)
        ? ''
        : `&category=${encodeURIComponent(board.slug)}`;
    const postings: ListResult['postings'][number][] = [];
    let complete = false;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const res = await client.fetch(
        { url: `https://www.themuse.com/api/public/jobs?page=${String(page)}${category}` },
        signal,
      );
      const parsed = MusePage.parse(JSON.parse(res.body.toString('utf8')));
      for (const j of parsed.results) {
        postings.push({ externalId: String(j.id), url: j.refs.landing_page, payload: j });
      }
      if (page + 1 >= parsed.page_count) {
        complete = true;
        break;
      }
    }
    return complete ? { notModified: false, postings } : { notModified: false, postings, complete };
  },
  normalize(posting) {
    const j = MuseJob.parse(posting.payload);
    const location = j.locations?.map((l) => l.name).join('; ');
    const remoteType = remoteTypeFrom(location ?? '');
    return {
      externalId: posting.externalId,
      canonicalUrl: j.refs.landing_page,
      title: clip(j.company === undefined ? j.name : `${j.name} at ${j.company.name}`, 300),
      ...(location === undefined || location === '' ? {} : { location: clip(location, 300) }),
      ...(remoteType === undefined ? {} : { remoteType }),
      ...(j.contents === undefined ? {} : { descriptionText: htmlToText(j.contents) }),
      ...(j.publication_date === undefined ? {} : { postedAt: new Date(j.publication_date) }),
    };
  },
};
