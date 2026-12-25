/**
 * Licence-gated aggregators (T-305): Adzuna and USAJOBS. Both ship OFF (see registry.ts) until
 * someone records a licence review. Adzuna needs credentials injected by the caller, never read
 * from the environment here; USAJOBS needs request headers the fetch stack does not yet send, so
 * its list() refuses until that lands.
 */
import { z } from 'zod';
import type { DiscoveryClient, ListResult, SourceConnector } from '../core/connector.js';
import { clip, htmlToText } from './text.js';

export const ADZUNA_SOURCE_KEY = 'adzuna';
export const USAJOBS_SOURCE_KEY = 'usajobs';

const AdzunaJob = z.object({
  id: z.union([z.string(), z.number()]),
  title: z.string(),
  description: z.string().optional(),
  redirect_url: z.string(),
  created: z.string().optional(),
  location: z.object({ display_name: z.string() }).optional(),
  company: z.object({ display_name: z.string() }).optional(),
  salary_min: z.number().nullable().optional(),
  salary_max: z.number().nullable().optional(),
});
const AdzunaPage = z.object({ results: z.array(AdzunaJob) });

export interface AdzunaCredentials {
  readonly appId: string;
  readonly appKey: string;
}

const ADZUNA_SOURCE: SourceConnector['source'] = {
  key: ADZUNA_SOURCE_KEY,
  name: 'Adzuna',
  licenceNote:
    'Commercial use needs an Adzuna licence after the 14-day trial; show the Adzuna attribution logo. Keep OFF until the licence is recorded.',
  terms: {
    v: 1,
    source: ADZUNA_SOURCE_KEY,
    access: 'licensed',
    automatedApply: 'manual_only',
    attributionRequired: true,
    rawRetentionDays: 7,
    reviewedAt: '2026-12-19',
  },
};

function normalizeAdzuna(
  posting: Parameters<SourceConnector['normalize']>[0],
): ReturnType<SourceConnector['normalize']> {
  const j = AdzunaJob.parse(posting.payload);
  const hasComp = j.salary_min != null && j.salary_max != null;
  return {
    externalId: String(j.id),
    canonicalUrl: j.redirect_url,
    title: clip(j.company === undefined ? j.title : `${j.title} at ${j.company.display_name}`, 300),
    ...(j.location === undefined ? {} : { location: clip(j.location.display_name, 300) }),
    ...(j.description === undefined ? {} : { descriptionText: htmlToText(j.description) }),
    ...(hasComp
      ? {
          compMin: Math.round(j.salary_min ?? 0),
          compMax: Math.round(j.salary_max ?? 0),
          compCurrency: 'USD',
        }
      : {}),
    ...(j.created === undefined ? {} : { postedAt: new Date(j.created) }),
  };
}

/** Adzuna: free dev key, but commercial use needs a licence after a 14-day trial; logo attribution. */
export function createAdzunaConnector(creds: AdzunaCredentials): SourceConnector {
  return {
    ats: 'adzuna',
    mode: 'api',
    source: ADZUNA_SOURCE,
    async list(board, client: DiscoveryClient, signal?: AbortSignal): Promise<ListResult> {
      // board.slug is a search phrase.
      const what = encodeURIComponent(board.slug.slice(0, 100));
      const url =
        `https://api.adzuna.com/v1/api/jobs/us/search/1?app_id=${encodeURIComponent(creds.appId)}` +
        `&app_key=${encodeURIComponent(creds.appKey)}&results_per_page=50&what=${what}`;
      let body: Buffer;
      try {
        body = (await client.fetch({ url }, signal)).body;
      } catch {
        // The request URL carries the key; never let it reach logs through the error.
        throw new Error('adzuna request failed');
      }
      const parsed = AdzunaPage.parse(JSON.parse(body.toString('utf8')));
      return {
        notModified: false,
        postings: parsed.results.map((j) => ({
          externalId: String(j.id),
          url: j.redirect_url,
          payload: j,
        })),
      };
    },
    normalize: normalizeAdzuna,
  };
}

const UsaJob = z.object({
  MatchedObjectId: z.string(),
  PositionTitle: z.string(),
  PositionURI: z.string(),
  OrganizationName: z.string().optional(),
  PositionLocationDisplay: z.string().optional(),
  PublicationStartDate: z.string().optional(),
});

/** USAJOBS: licensed to the registering company; no resale or derivatives without written approval. */
export const usajobsConnector: SourceConnector = {
  ats: 'usajobs',
  mode: 'api',
  source: {
    key: USAJOBS_SOURCE_KEY,
    name: 'USAJOBS',
    licenceNote:
      'USAJOBS API key is licensed to the registering company; no resale or derivative works without written approval. Keep OFF until reviewed.',
    terms: {
      v: 1,
      source: USAJOBS_SOURCE_KEY,
      access: 'licensed',
      automatedApply: 'manual_only',
      attributionRequired: true,
      rawRetentionDays: 7,
      reviewedAt: '2026-12-19',
    },
  },
  list(): Promise<ListResult> {
    return Promise.reject(
      new Error(
        'usajobs needs Authorization-Key and User-Agent headers; fetch stack support pending',
      ),
    );
  },
  normalize(posting) {
    const j = UsaJob.parse(posting.payload);
    return {
      externalId: j.MatchedObjectId,
      canonicalUrl: j.PositionURI,
      title: clip(
        j.OrganizationName === undefined
          ? j.PositionTitle
          : `${j.PositionTitle} at ${j.OrganizationName}`,
        300,
      ),
      ...(j.PositionLocationDisplay === undefined
        ? {}
        : { location: clip(j.PositionLocationDisplay, 300) }),
      ...(j.PublicationStartDate === undefined
        ? {}
        : { postedAt: new Date(j.PublicationStartDate) }),
    };
  },
};
