/**
 * Ashby public job posting API connector (T-302, doc 02 R-1).
 *
 *   list: GET api.ashbyhq.com/posting-api/job-board/{board}?includeCompensation=true
 *
 * Compensation comes as tiers; the annual Salary component is used for the range.
 * Ashby has no public submit API; applying goes through the posting's page.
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

export const ASHBY_SOURCE = 'ashby_api';

const Component = z.looseObject({
  compensationType: z.string().nullish(),
  interval: z.string().nullish(),
  currencyCode: z.string().nullish(),
  minValue: z.number().nullish(),
  maxValue: z.number().nullish(),
});
const Job = z.looseObject({
  id: z.string().min(1),
  title: z.string().min(1),
  jobUrl: z.string(),
  applyUrl: z.string().nullish(),
  location: z.string().nullish(),
  secondaryLocations: z.array(z.looseObject({ location: z.string().nullish() })).nullish(),
  employmentType: z.string().nullish(),
  isListed: z.boolean().nullish(),
  isRemote: z.boolean().nullish(),
  workplaceType: z.string().nullish(),
  publishedAt: z.string().nullish(),
  descriptionPlain: z.string().nullish(),
  descriptionHtml: z.string().nullish(),
  compensation: z
    .looseObject({
      summaryComponents: z.array(Component).nullish(),
      compensationTiers: z
        .array(z.looseObject({ components: z.array(Component).nullish() }))
        .nullish(),
    })
    .nullish(),
});
type AshbyJob = z.infer<typeof Job>;

const WORKPLACE: Readonly<Record<string, NormalizedJob['remoteType']>> = {
  onsite: 'onsite',
  remote: 'remote',
  hybrid: 'hybrid',
};

function salary(
  job: AshbyJob,
): Pick<NormalizedJob, 'compMin' | 'compMax' | 'compCurrency' | 'payPeriod'> {
  const comps = [
    ...(job.compensation?.summaryComponents ?? []),
    ...(job.compensation?.compensationTiers ?? []).flatMap((t) => t.components ?? []),
  ].filter(
    (c) =>
      c.compensationType === 'Salary' &&
      payPeriodOf(c.interval) !== undefined &&
      typeof c.minValue === 'number' &&
      typeof c.maxValue === 'number' &&
      /^[A-Z]{3}$/.test(c.currencyCode ?? ''),
  );
  const currency = comps[0]?.currencyCode ?? undefined;
  const period = payPeriodOf(comps[0]?.interval);
  if (currency === undefined || period === undefined) return {};
  // Tiers may differ in currency or period; only the first's kind is combined (figures of
  // different periods are never mixed).
  const same = comps.filter(
    (c) => c.currencyCode === currency && payPeriodOf(c.interval) === period,
  );
  return {
    compMin: statedFigure(Math.min(...same.map((c) => c.minValue ?? 0)), period),
    compMax: statedFigure(Math.max(...same.map((c) => c.maxValue ?? 0)), period),
    compCurrency: currency,
    ...(period === 'year' ? {} : { payPeriod: period }),
  };
}

export const ashbyConnector: SourceConnector = {
  ats: 'ashby',
  mode: 'api',
  source: {
    key: ASHBY_SOURCE,
    name: 'Ashby public job posting API',
    licenceNote:
      'Public read-only posting API (developers.ashbyhq.com/docs/public-job-posting-api), no key. Postings are the employer’s own public listings. Ashby has no public submit API.',
    terms: publicApiTerms(ASHBY_SOURCE),
  },

  async list(board: BoardRef, client: DiscoveryClient, signal?: AbortSignal): Promise<ListResult> {
    return readLargeList(client, signal, async (onLarge) => {
      const res = await getJsonItems(
        client,
        `https://api.ashbyhq.com/posting-api/job-board/${assertSlug(board.slug)}?includeCompensation=true`,
        'ashby list',
        board,
        'jobs',
        signal,
        { onLarge },
      );
      if (res.notModified) return { notModified: true, postings: [] };
      const { read, rejected } = readEntries(res.items, Job, 'id');
      return {
        notModified: false,
        ...rejectedPart(rejected),
        postings: read
          .filter((j) => j.isListed !== false)
          .map((j) => ({ externalId: j.id, url: j.jobUrl, payload: j })),
        ...validators(res),
      };
    });
  },

  normalize(posting): NormalizedJob {
    const j = posting.payload as AshbyJob;
    const remote =
      WORKPLACE[(j.workplaceType ?? '').toLowerCase()] ??
      (j.isRemote === true ? 'remote' : undefined);
    const text =
      j.descriptionPlain ?? (j.descriptionHtml ? htmlToText(j.descriptionHtml) : undefined);
    return defined({
      externalId: j.id,
      canonicalUrl: j.jobUrl,
      applyUrl: j.applyUrl ?? undefined,
      title: j.title,
      // T-830: the main place first, then every secondary one.
      location: joinLocations([j.location, ...(j.secondaryLocations ?? []).map((l) => l.location)]),
      employmentType: employmentTypeOf(j.employmentType),
      remoteType: remote,
      ...salary(j),
      descriptionText: text?.slice(0, 100_000),
      postedAt: parseDate(j.publishedAt),
    });
  },

  postingUrl(posting, board) {
    return `https://jobs.ashbyhq.com/${assertSlug(board.slug)}/${encodeURIComponent(posting.externalId)}`;
  },
};
