/**
 * Hacker News "Ask HN: Who is hiring?" via the Algolia HN API (T-305). Posts are user content:
 * every job links to the HN comment, the apply URL is only a link found in the comment, and we
 * keep the text only for the retention window in the terms flags.
 */
import { z } from 'zod';
import type { BoardRef, DiscoveryClient, ListResult, SourceConnector } from '../core/connector.js';
import { clip, firstHttpsUrl, htmlToText, remoteTypeFrom } from './text.js';

const API = 'https://hn.algolia.com/api/v1';
const MAX_PAGES = 5;

const StorySearch = z.object({
  hits: z.array(z.object({ objectID: z.string(), title: z.string().nullable().optional() })),
});
const Comments = z.object({
  nbPages: z.number().int().nonnegative(),
  hits: z.array(
    z.object({
      objectID: z.string(),
      parent_id: z.number().int().nullable().optional(),
      story_id: z.number().int().nullable().optional(),
      author: z.string().nullable().optional(),
      comment_text: z.string().nullable().optional(),
      created_at_i: z.number().int().nullable().optional(),
    }),
  ),
});

export const HN_SOURCE_KEY = 'hn_whos_hiring';

export const hnConnector: SourceConnector = {
  ats: 'hn_whos_hiring',
  mode: 'api',
  source: {
    key: HN_SOURCE_KEY,
    name: 'Hacker News: Who is hiring?',
    licenceNote:
      'Algolia HN search API is public. Posts are user content: link to the HN thread, keep text only for the retention window.',
    terms: {
      v: 1,
      source: HN_SOURCE_KEY,
      access: 'public_api',
      automatedApply: 'manual_only',
      attributionRequired: true,
      rawRetentionDays: 30,
      reviewedAt: '2026-12-19',
    },
  },
  async list(board: BoardRef, client: DiscoveryClient, signal?: AbortSignal): Promise<ListResult> {
    // board.slug is a story id, or "latest" to find this month's thread.
    let storyId = board.slug;
    if (storyId === 'latest') {
      const res = await client.fetch(
        { url: `${API}/search_by_date?tags=story,author_whoishiring&hitsPerPage=10` },
        signal,
      );
      const stories = StorySearch.parse(JSON.parse(res.body.toString('utf8')));
      const hit = stories.hits.find((h) => (h.title ?? '').startsWith('Ask HN: Who is hiring?'));
      if (hit === undefined) return { notModified: false, postings: [] };
      storyId = hit.objectID;
    } else if (!/^\d{1,12}$/.test(storyId)) {
      throw new Error('hn board slug must be "latest" or a numeric story id');
    }
    const postings: ListResult['postings'][number][] = [];
    let complete = false;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const res = await client.fetch(
        {
          url: `${API}/search_by_date?tags=comment,story_${storyId}&hitsPerPage=200&page=${String(page)}`,
        },
        signal,
      );
      const parsed = Comments.parse(JSON.parse(res.body.toString('utf8')));
      for (const c of parsed.hits) {
        // Top-level comments only; replies are candidates talking, not postings.
        if (String(c.parent_id ?? '') !== storyId) continue;
        if ((c.comment_text ?? '').trim() === '') continue;
        postings.push({
          externalId: c.objectID,
          url: `https://news.ycombinator.com/item?id=${c.objectID}`,
          payload: c,
        });
      }
      if (page + 1 >= parsed.nbPages) {
        complete = true;
        break;
      }
    }
    return complete ? { notModified: false, postings } : { notModified: false, postings, complete };
  },
  normalize(posting) {
    const p = Comments.shape.hits.element.parse(posting.payload);
    const text = htmlToText(p.comment_text ?? '', 20_000);
    const first = text.split('\n', 1)[0] ?? '';
    const parts = first
      .split('|')
      .map((s) => s.trim())
      .filter((s) => s !== '');
    const company = parts[0] ?? 'Unknown company';
    const role = parts.find(
      (s, i) =>
        i > 0 &&
        /engineer|developer|designer|manager|scientist|analyst|lead|sre|devops|product/i.test(s),
    );
    const title = clip(role !== undefined ? `${role} at ${company}` : first || company, 300);
    const rest = parts.slice(1).join(' | ');
    const apply = firstHttpsUrl(text);
    const remoteType = remoteTypeFrom(rest);
    return {
      externalId: posting.externalId,
      canonicalUrl: posting.url,
      ...(apply === undefined ? {} : { applyUrl: apply }),
      title,
      ...(parts[2] === undefined ? {} : { location: clip(parts[2], 300) }),
      ...(remoteType === undefined ? {} : { remoteType }),
      descriptionText: text,
      ...(p.created_at_i == null ? {} : { postedAt: new Date(p.created_at_i * 1000) }),
    };
  },
};
