import { z } from 'zod';
import { Id, strict } from '../common';
import { defineContract, withMobile, type AuthPolicy } from '../route';

/** Job title catalog (T-201): title search for autocomplete, with the licence notices to display. */
const AUTH_WEB: AuthPolicy = { kind: 'authenticated', audiences: ['web'] };

export const TitleSearchHit = z.object({
  id: Id,
  title: z.string(),
  familyId: Id,
  familyName: z.string(),
  onetCode: z.string().nullable(),
  seniority: z.string().nullable(),
  /** Attribution tag of the source row (null for rows with none); its notice is in `attributions`. */
  attribution: z.string().nullable(),
});

export const AttributionNotice = z.object({
  tag: z.string(),
  text: z.string(),
  licence: z.string(),
  url: z.string(),
});

export const TitleSearchResult = z.object({
  hits: z.array(TitleSearchHit),
  /** Notices the client must show next to these hits (T-201 AC 3, O*NET CC BY 4.0). */
  attributions: z.array(AttributionNotice),
});
export type TitleSearchResult = z.infer<typeof TitleSearchResult>;

export const catalogTitlesSearch = defineContract({
  id: 'catalog.titlesSearch',
  method: 'GET',
  path: '/v1/catalog/titles',
  query: strict({
    q: z.string().trim().min(1).max(120),
    limit: z.coerce.number().int().min(1).max(20).optional(),
  }),
  response: TitleSearchResult,
  auth: withMobile(AUTH_WEB),
  rateLimit: 'default',
});
