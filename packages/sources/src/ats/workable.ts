/**
 * Workable widget API connector (T-303, doc 02 R-1).
 *
 *   list: GET apply.workable.com/api/v1/widget/accounts/{account}?details=true
 *
 * The widget endpoint is the public feed behind Workable's careers embed; with
 * `details=true` it includes descriptions. An unknown account answers 404, which
 * becomes ConnectorError `unknown_company`.
 */
import { z } from 'zod';
import { LIST_MAX_BYTES } from '../core/fetcher.js';
import { readLargeList } from '../core/large-lists.js';
import type {
  BoardRef,
  DiscoveryClient,
  ListResult,
  NormalizedJob,
  SourceConnector,
} from '../core/connector.js';
import {
  assertSlug,
  ConnectorError,
  defined,
  getJson,
  parseDate,
  publicApiTerms,
  readEntries,
  rejectedPart,
  validators,
} from './common.js';
import { htmlToText } from './html.js';

export const WORKABLE_SOURCE = 'workable_api';

const Job = z.looseObject({
  shortcode: z.string().min(1),
  title: z.string().min(1),
  url: z.string(),
  application_url: z.string().nullish(),
  description: z.string().nullish(),
  telecommuting: z.boolean().nullish(),
  city: z.string().nullish(),
  state: z.string().nullish(),
  country: z.string().nullish(),
  published_on: z.string().nullish(),
  created_at: z.string().nullish(),
});
type WorkableJob = z.infer<typeof Job>;
const Body = z.looseObject({ jobs: z.array(z.unknown()) });

export const workableConnector: SourceConnector = {
  ats: 'workable',
  mode: 'api',
  source: {
    key: WORKABLE_SOURCE,
    name: 'Workable widget API',
    licenceNote:
      'Public widget feed used by Workable careers embeds, no key. Jobs are the employer’s own public listings.',
    terms: publicApiTerms(WORKABLE_SOURCE),
  },

  async list(board: BoardRef, client: DiscoveryClient, signal?: AbortSignal): Promise<ListResult> {
    return readLargeList(client, signal, async (onLarge) => {
      const account = assertSlug(board.slug);
      let res;
      try {
        res = await getJson(
          client,
          `https://apply.workable.com/api/v1/widget/accounts/${account}?details=true`,
          'workable list',
          board,
          signal,
          { maxBytes: LIST_MAX_BYTES, onLarge },
        );
      } catch (err) {
        if (err instanceof ConnectorError && err.code === 'http_404') {
          throw new ConnectorError('unknown_company', 'workable account does not exist');
        }
        throw err;
      }
      if (res.notModified) return { notModified: true, postings: [] };
      const { read, rejected } = readEntries(Body.parse(res.json).jobs, Job, 'shortcode');
      return {
        notModified: false,
        ...rejectedPart(rejected),
        postings: read.map((j) => ({
          externalId: j.shortcode,
          url: j.url,
          payload: j,
        })),
        ...validators(res),
      };
    });
  },

  normalize(posting): NormalizedJob {
    const j = posting.payload as WorkableJob;
    const place = [j.city, j.state, j.country].filter((x): x is string => Boolean(x)).join(', ');
    return defined({
      externalId: j.shortcode,
      canonicalUrl: j.url,
      applyUrl: j.application_url ?? undefined,
      title: j.title,
      location: place === '' ? undefined : place.slice(0, 300),
      remoteType: j.telecommuting === true ? 'remote' : undefined,
      descriptionText: j.description ? htmlToText(j.description) : undefined,
      postedAt: parseDate(j.published_on ?? j.created_at),
    });
  },

  postingUrl(posting, board) {
    return `https://apply.workable.com/${assertSlug(board.slug)}/j/${encodeURIComponent(posting.externalId)}/`;
  },
};
