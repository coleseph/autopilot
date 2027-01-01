/**
 * Recruitee offers API connector (T-303, doc 02 R-1).
 *
 *   list: GET {company}.recruitee.com/api/offers/
 *
 * Quirk: the company is a subdomain, so a wrong slug fails at DNS rather than with
 * a 404. That surfaces as ConnectorError `unknown_company` (the registry's health
 * check retires such boards, T-304). The slug is a single host label so it cannot
 * point the request at another domain.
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
import { FetchPolicyError } from '../core/net-policy.js';
import {
  assertHostLabel,
  ConnectorError,
  defined,
  employmentTypeOf,
  getJsonItems,
  parseDate,
  payPeriodOf,
  publicApiTerms,
  readEntries,
  rejectedPart,
  statedFigure,
  validators,
} from './common.js';
import { htmlToText } from './html.js';

export const RECRUITEE_SOURCE = 'recruitee_api';

const Offer = z.looseObject({
  id: z.union([z.number().int(), z.string().min(1)]).transform(String),
  title: z.string().min(1),
  careers_url: z.string(),
  careers_apply_url: z.string().nullish(),
  description: z.string().nullish(),
  requirements: z.string().nullish(),
  location: z.string().nullish(),
  employment_type_code: z.string().nullish(),
  remote: z.boolean().nullish(),
  hybrid: z.boolean().nullish(),
  published_at: z.string().nullish(),
  salary: z
    .looseObject({
      min: z.union([z.number(), z.string()]).nullish(),
      max: z.union([z.number(), z.string()]).nullish(),
      currency: z.string().nullish(),
      period: z.string().nullish(),
    })
    .nullish(),
});
type RecruiteeOffer = z.infer<typeof Offer>;

function salary(
  o: RecruiteeOffer,
): Pick<NormalizedJob, 'compMin' | 'compMax' | 'compCurrency' | 'payPeriod'> {
  const s = o.salary;
  const min = Number(s?.min);
  const max = Number(s?.max);
  if (!s || !Number.isFinite(min) || !Number.isFinite(max) || min <= 0 || max < min) return {};
  const period = s.period === undefined || s.period === null ? 'year' : payPeriodOf(s.period);
  if (period === undefined) return {};
  if (!s.currency || !/^[A-Z]{3}$/.test(s.currency.toUpperCase())) return {};
  return {
    compMin: statedFigure(min, period),
    compMax: statedFigure(max, period),
    compCurrency: s.currency.toUpperCase(),
    ...(period === 'year' ? {} : { payPeriod: period }),
  };
}

export const recruiteeConnector: SourceConnector = {
  ats: 'recruitee',
  mode: 'api',
  source: {
    key: RECRUITEE_SOURCE,
    name: 'Recruitee offers API',
    licenceNote:
      'Public read-only offers endpoint behind each company’s careers site, no key. Offers are the employer’s own public listings.',
    terms: publicApiTerms(RECRUITEE_SOURCE),
  },

  async list(board: BoardRef, client: DiscoveryClient, signal?: AbortSignal): Promise<ListResult> {
    return readLargeList(client, signal, async (onLarge) => {
      const host = `${assertHostLabel(board.slug)}.recruitee.com`;
      let res;
      try {
        res = await getJsonItems(
          client,
          `https://${host}/api/offers/`,
          'recruitee list',
          board,
          'offers',
          signal,
          { onLarge },
        );
      } catch (err) {
        if (err instanceof FetchPolicyError && err.code === 'dns_no_answer') {
          throw new ConnectorError('unknown_company', 'recruitee company does not exist');
        }
        throw err;
      }
      if (res.notModified) return { notModified: true, postings: [] };
      const { read, rejected } = readEntries(res.items, Offer, 'id');
      return {
        notModified: false,
        ...rejectedPart(rejected),
        postings: read.map((o) => ({
          externalId: o.id,
          url: o.careers_url,
          payload: o,
        })),
        ...validators(res),
      };
    });
  },

  normalize(posting): NormalizedJob {
    const o = posting.payload as RecruiteeOffer;
    const html = [o.description, o.requirements].filter((x): x is string => Boolean(x)).join('\n');
    return defined({
      externalId: o.id,
      canonicalUrl: o.careers_url,
      applyUrl: o.careers_apply_url ?? undefined,
      title: o.title,
      location: o.location ? o.location.slice(0, 300) : undefined,
      employmentType: employmentTypeOf(o.employment_type_code),
      remoteType: o.remote === true ? 'remote' : o.hybrid === true ? 'hybrid' : undefined,
      ...salary(o),
      descriptionText: html === '' ? undefined : htmlToText(html),
      postedAt: parseDate(o.published_at),
    });
  },

  postingUrl(posting, board) {
    // Recruitee's own page is addressed by the offer's slug, which the list may not carry.
    const slug = (posting.payload as { slug?: unknown }).slug;
    if (typeof slug !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/u.test(slug)) return null;
    return `https://${assertHostLabel(board.slug)}.recruitee.com/o/${slug}`;
  },
};
