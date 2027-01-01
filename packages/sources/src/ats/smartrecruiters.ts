/**
 * SmartRecruiters Posting API connector (T-303, doc 02 R-1).
 *
 *   list:   GET api.smartrecruiters.com/v1/companies/{co}/postings?limit=100&offset=N
 *   detail: GET .../postings/{id}   (descriptions need this second call)
 *
 * Quirks: pages hold at most 100 postings, so the list walks pages (bounded at
 * MAX_PAGES, 20,000 postings; a longer board is returned with `complete: false`, never as a whole
 * one, so it closes no job); an unknown company answers 200 with zero results, which is an empty
 * board, not an error. Whole-list ETags don't apply to a paged list, so none is kept.
 */
import { z } from 'zod';
import type {
  BoardRef,
  DiscoveryClient,
  ListResult,
  NormalizedJob,
  RawPosting,
  RejectedEntry,
  SourceConnector,
} from '../core/connector.js';
import type { DetailRef, PostingDetail } from '../core/detail.js';
import {
  assertSlug,
  defined,
  employmentTypeOf,
  jsonBody,
  parseDate,
  publicApiTerms,
  readEntries,
  rejectedPart,
} from './common.js';
import { htmlToText } from './html.js';

export const SMARTRECRUITERS_SOURCE = 'smartrecruiters_api';
const HOST = 'https://api.smartrecruiters.com';
const PAGE = 100;
export const SMARTRECRUITERS_MAX_PAGES = 200;

const Location = z
  .looseObject({
    city: z.string().nullish(),
    region: z.string().nullish(),
    country: z.string().nullish(),
    remote: z.boolean().nullish(),
    hybrid: z.boolean().nullish(),
  })
  .nullish();
const ListItem = z.looseObject({
  id: z.string().min(1),
  name: z.string().min(1),
  releasedDate: z.string().nullish(),
  location: Location,
  typeOfEmployment: z.looseObject({ label: z.string().nullish() }).nullish(),
});
const Page = z.looseObject({
  offset: z.number().int().nonnegative().nullish(),
  totalFound: z.number().int().nonnegative(),
  content: z.array(z.unknown()),
});
const Section = z.looseObject({ text: z.string().nullish() }).nullish();
const Detail = z.looseObject({
  applyUrl: z.string().nullish(),
  location: Location,
  jobAd: z
    .looseObject({
      sections: z
        .looseObject({
          jobDescription: Section,
          qualifications: Section,
          additionalInformation: Section,
        })
        .nullish(),
    })
    .nullish(),
});

interface Payload {
  readonly company: string;
  readonly item: z.infer<typeof ListItem>;
  readonly detail?: z.infer<typeof Detail>;
}
const payload = (p: RawPosting): Payload => p.payload as Payload;

function locationText(loc: z.infer<typeof Location>): string | undefined {
  const parts = [loc?.city, loc?.region, loc?.country?.toUpperCase()].filter(
    (x): x is string => typeof x === 'string' && x !== '',
  );
  return parts.length === 0 ? undefined : parts.join(', ').slice(0, 300);
}

/** The posting's text from the detail's sections; undefined when it has none. */
function descriptionOf(detail: z.infer<typeof Detail>): string | undefined {
  const s = detail.jobAd?.sections;
  const html = [s?.jobDescription?.text, s?.qualifications?.text, s?.additionalInformation?.text]
    .filter((x): x is string => typeof x === 'string' && x !== '')
    .join('\n');
  return html === '' ? undefined : htmlToText(html);
}

/** One detail call; null on a 404 or a 410. */
async function getDetail(
  ref: DetailRef,
  client: DiscoveryClient,
  signal: AbortSignal | undefined,
): Promise<z.infer<typeof Detail> | null> {
  const res = await client.fetch(
    {
      url: `${HOST}/v1/companies/${assertSlug(ref.slug)}/postings/${encodeURIComponent(ref.id)}`,
      accept: 'application/json',
    },
    signal,
  );
  if (res.status === 404 || res.status === 410) return null;
  return Detail.parse(jsonBody(res, 'smartrecruiters detail'));
}

export const smartrecruitersConnector: SourceConnector = {
  ats: 'smartrecruiters',
  mode: 'api',
  source: {
    key: SMARTRECRUITERS_SOURCE,
    name: 'SmartRecruiters Posting API',
    licenceNote:
      'Public read-only Posting API for published jobs, no key for GET (developers.smartrecruiters.com). Postings are the employer’s own public listings.',
    terms: publicApiTerms(SMARTRECRUITERS_SOURCE),
  },

  async list(board: BoardRef, client: DiscoveryClient, signal?: AbortSignal): Promise<ListResult> {
    const company = assertSlug(board.slug);
    const postings: RawPosting[] = [];
    const rejected: RejectedEntry[] = [];
    let complete = false;
    for (let page = 0; page < SMARTRECRUITERS_MAX_PAGES; page++) {
      const offset = page * PAGE;
      const res = await client.fetch(
        {
          url: `${HOST}/v1/companies/${company}/postings?limit=${String(PAGE)}&offset=${String(offset)}`,
          accept: 'application/json',
        },
        signal,
      );
      const body = Page.parse(jsonBody(res, 'smartrecruiters list'));
      const entries = readEntries(body.content, ListItem, 'id');
      rejected.push(...entries.rejected);
      for (const item of entries.read) {
        postings.push({
          externalId: item.id,
          url: `https://jobs.smartrecruiters.com/${company}/${encodeURIComponent(item.id)}`,
          payload: { company, item } satisfies Payload,
        });
      }
      if (body.content.length === 0 || offset + body.content.length >= body.totalFound) {
        complete = true;
        break;
      }
    }
    return complete
      ? { notModified: false, postings, ...rejectedPart(rejected) }
      : { notModified: false, postings, complete, ...rejectedPart(rejected) };
  },

  async fetchDetail(posting, client, signal) {
    const { company, item } = payload(posting);
    const detail = await getDetail({ v: 1, slug: company, id: item.id }, client, signal);
    if (detail === null) return posting; // closed since the list call
    return { ...posting, payload: { company, item, detail } satisfies Payload };
  },

  detail: {
    adds: ['text'],
    ref(posting): DetailRef {
      const { company, item } = payload(posting);
      return { v: 1, slug: assertSlug(company), id: item.id };
    },
    async fetch(ref, client, signal): Promise<PostingDetail | 'gone'> {
      const detail = await getDetail(ref, client, signal);
      return detail === null ? 'gone' : { text: { description: descriptionOf(detail) } };
    },
  },

  normalize(posting): NormalizedJob {
    const { item, detail } = payload(posting);
    const loc = detail?.location ?? item.location;
    return defined({
      externalId: item.id,
      canonicalUrl: posting.url,
      applyUrl: detail?.applyUrl ?? undefined,
      title: item.name,
      location: locationText(loc),
      employmentType: employmentTypeOf(item.typeOfEmployment?.label),
      remoteType: loc?.remote === true ? 'remote' : loc?.hybrid === true ? 'hybrid' : undefined,
      descriptionText: detail === undefined ? undefined : descriptionOf(detail),
      postedAt: parseDate(item.releasedDate),
    });
  },
};
