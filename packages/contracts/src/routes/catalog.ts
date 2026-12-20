import { z } from 'zod';
import { Id, strict } from '../common';
import { defineContract, type AuthPolicy } from '../route';

/**
 * Title catalog search (T-201, T-721): the profile screens pick target titles from the pre-seeded
 * catalog, never free text. Read-only; the notices must be shown next to the hits (T-201 AC3).
 */
const AUTH_WEB: AuthPolicy = { kind: 'authenticated', audiences: ['web'] };

export const TitleHitView = z.object({
  id: Id,
  title: z.string(),
  familyName: z.string(),
  seniority: z.string().nullable(),
});
export type TitleHitView = z.infer<typeof TitleHitView>;

export const AttributionView = z.object({
  tag: z.string(),
  text: z.string(),
  licence: z.string(),
  url: z.string(),
});

export const catalogTitlesSearch = defineContract({
  id: 'catalog.titlesSearch',
  method: 'GET',
  path: '/v1/catalog/titles',
  query: strict({ q: z.string().trim().min(1).max(100) }),
  response: z.object({
    hits: z.array(TitleHitView).max(20),
    attributions: z.array(AttributionView),
  }),
  auth: AUTH_WEB,
});
