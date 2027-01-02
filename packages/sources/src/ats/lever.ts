/**
 * Lever Postings API connector (T-302, doc 02 R-1).
 *
 *   list: GET api.lever.co/v0/postings/{site}?mode=json
 *
 * Quirk: an unknown or throttled site can answer with an HTML page and a 200, so
 * the Content-Type is checked (ConnectorError not_json) before parsing. The apply
 * POST needs an employer key and is not used. EU-hosted sites (api.eu.lever.co)
 * are not covered until the registry records the region (T-304).
 */
import { z } from 'zod';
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
  defined,
  employmentTypeOf,
  getJsonItems,
  joinLocations,
  parseDate,
  payPeriodOf,
  publicApiTerms,
  readEntries,
  rejectedPart,
  statedFigure,
  validators,
} from './common.js';
import { htmlToText } from './html.js';

export const LEVER_SOURCE = 'lever_api';

const Posting = z.looseObject({
  id: z.string().min(1),
  text: z.string().min(1),
  hostedUrl: z.string(),
  applyUrl: z.string().nullish(),
  createdAt: z.number().nullish(),
  workplaceType: z.string().nullish(),
  descriptionPlain: z.string().nullish(),
  description: z.string().nullish(),
  additionalPlain: z.string().nullish(),
  categories: z
    .looseObject({
      location: z.string().nullish(),
      allLocations: z.array(z.string()).nullish(),
      commitment: z.string().nullish(),
    })
    .nullish(),
  salaryRange: z
    .looseObject({
      min: z.number().nullish(),
      max: z.number().nullish(),
      currency: z.string().nullish(),
      interval: z.string().nullish(),
    })
    .nullish(),
});
type LeverPosting = z.infer<typeof Posting>;

const WORKPLACE: Readonly<Record<string, NormalizedJob['remoteType']>> = {
  'on-site': 'onsite',
  onsite: 'onsite',
  remote: 'remote',
  hybrid: 'hybrid',
};

function salary(
  p: LeverPosting,
): Pick<NormalizedJob, 'compMin' | 'compMax' | 'compCurrency' | 'payPeriod'> {
  const r = p.salaryRange;
  if (!r || typeof r.min !== 'number' || typeof r.max !== 'number') return {};
  // T-830: the figures are kept as stated with their period (hour, month, year); the store converts.
  // An interval that names none of the three (a week, a day, one time) leaves the pay out.
  const period = r.interval === undefined || r.interval === null ? 'year' : payPeriodOf(r.interval);
  if (period === undefined) return {};
  if (!r.currency || !/^[A-Z]{3}$/.test(r.currency)) return {};
  return {
    compMin: statedFigure(r.min, period),
    compMax: statedFigure(r.max, period),
    compCurrency: r.currency,
    ...(period === 'year' ? {} : { payPeriod: period }),
  };
}

export const leverConnector: SourceConnector = {
  ats: 'lever',
  mode: 'api',
  source: {
    key: LEVER_SOURCE,
    name: 'Lever Postings API',
    licenceNote:
      'Public read-only Postings API for published jobs, no key for GET. Postings are the employer’s own public listings. The apply endpoint needs the employer’s key and is not used.',
    terms: publicApiTerms(LEVER_SOURCE),
  },

  async list(board: BoardRef, client: DiscoveryClient, signal?: AbortSignal): Promise<ListResult> {
    return readLargeList(client, signal, async (onLarge) => {
      const res = await getJsonItems(
        client,
        `https://api.lever.co/v0/postings/${assertSlug(board.slug)}?mode=json`,
        'lever list',
        board,
        null,
        signal,
        { onLarge },
      );
      if (res.notModified) return { notModified: true, postings: [] };
      const { read, rejected } = readEntries(res.items, Posting, 'id');
      return {
        notModified: false,
        ...rejectedPart(rejected),
        postings: read.map((p) => ({ externalId: p.id, url: p.hostedUrl, payload: p })),
        ...validators(res),
      };
    });
  },

  normalize(posting): NormalizedJob {
    const p = posting.payload as LeverPosting;
    // T-830: every place the posting names, its main one first.
    const location = joinLocations([p.categories?.location, ...(p.categories?.allLocations ?? [])]);
    const text =
      p.descriptionPlain ?? (p.description ? htmlToText(p.description) : undefined) ?? undefined;
    const extra = p.additionalPlain ?? undefined;
    return defined({
      externalId: p.id,
      canonicalUrl: p.hostedUrl,
      applyUrl: p.applyUrl ?? undefined,
      title: p.text,
      location,
      employmentType: employmentTypeOf(p.categories?.commitment),
      remoteType: WORKPLACE[(p.workplaceType ?? '').toLowerCase()],
      ...salary(p),
      descriptionText:
        text === undefined ? undefined : (extra ? `${text}\n\n${extra}` : text).slice(0, 100_000),
      postedAt: parseDate(p.createdAt),
    });
  },

  postingUrl(posting, board) {
    return `https://jobs.lever.co/${assertSlug(board.slug)}/${encodeURIComponent(posting.externalId)}`;
  },
};
