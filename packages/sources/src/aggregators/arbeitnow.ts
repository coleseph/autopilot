/** Arbeitnow job-board API (T-305). Free; a link back is requested. EU-heavy. */
import { z } from 'zod';
import type { DiscoveryClient, ListResult, SourceConnector } from '../core/connector.js';
import { clip, htmlToText } from './text.js';

const MAX_PAGES = 3;
export const ARBEITNOW_SOURCE_KEY = 'arbeitnow';

const Job = z.object({
  slug: z.string(),
  company_name: z.string(),
  title: z.string(),
  description: z.string().optional(),
  remote: z.boolean().optional(),
  url: z.string(),
  location: z.string().optional(),
  created_at: z.number().int().optional(),
});
const Page = z.object({
  data: z.array(Job),
  links: z.object({ next: z.string().nullable() }).partial().optional(),
});

export const arbeitnowConnector: SourceConnector = {
  ats: 'arbeitnow',
  mode: 'api',
  source: {
    key: ARBEITNOW_SOURCE_KEY,
    name: 'Arbeitnow',
    licenceNote: 'Arbeitnow job-board API is free to use; a link back to the posting is requested.',
    terms: {
      v: 1,
      source: ARBEITNOW_SOURCE_KEY,
      access: 'public_api',
      automatedApply: 'manual_only',
      attributionRequired: true,
      rawRetentionDays: 30,
      reviewedAt: '2026-12-19',
    },
  },
  async list(_board, client: DiscoveryClient, signal?: AbortSignal): Promise<ListResult> {
    const postings: ListResult['postings'][number][] = [];
    let complete = false;
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const res = await client.fetch(
        { url: `https://www.arbeitnow.com/api/job-board-api?page=${String(page)}` },
        signal,
      );
      const parsed = Page.parse(JSON.parse(res.body.toString('utf8')));
      for (const j of parsed.data) postings.push({ externalId: j.slug, url: j.url, payload: j });
      if (parsed.links?.next == null) {
        complete = true;
        break;
      }
    }
    return complete ? { notModified: false, postings } : { notModified: false, postings, complete };
  },
  normalize(posting) {
    const j = Job.parse(posting.payload);
    return {
      externalId: j.slug,
      canonicalUrl: j.url,
      title: clip(`${j.title} at ${j.company_name}`, 300),
      ...(j.location === undefined || j.location === '' ? {} : { location: clip(j.location, 300) }),
      ...(j.remote === true ? { remoteType: 'remote' as const } : {}),
      ...(j.description === undefined ? {} : { descriptionText: htmlToText(j.description) }),
      ...(j.created_at === undefined ? {} : { postedAt: new Date(j.created_at * 1000) }),
    };
  },
};
