import { z } from 'zod';
import { Id, strict } from '../common';
import { defineContract, type AuthPolicy } from '../route';
import {
  JobSearchFilters,
  POSTED_WITHIN_DAYS,
  RADIUS_KM,
  REMOTE_TYPES,
  SOURCE_TIERS,
} from './job-search';

/**
 * Saved searches (T-963). A saved search is the filters of a job search with a name and a way to
 * hear about new matches: always in the app, and by email or push at once, daily or weekly. The name
 * and the filters are S2 (the text query can hold personal details): they appear in these bodies
 * and nowhere else, never in a log, an audit row, an event or an address.
 */
const AUTH: AuthPolicy = { kind: 'authenticated', audiences: ['web'] };

export const SAVED_SEARCH_MAX = 25;
export const SAVED_SEARCH_CADENCES = ['instant', 'daily', 'weekly'] as const;
export const SavedSearchCadence = z.enum(SAVED_SEARCH_CADENCES);
export type SavedSearchCadence = z.infer<typeof SavedSearchCadence>;

/**
 * The filters of a search, in JSON's own types (a list is a list, a flag is a boolean), without the
 * sort or the page: those belong to a view, not to a search. Same fields and limits as
 * `JobSearchFilters`, so a saved search can be run as the search it was saved from.
 */
export const SavedSearchFilters = strict({
  q: JobSearchFilters.q,
  title: z.array(Id).max(10).optional(),
  place: Id.optional(),
  radiusKm: z.number().int().min(RADIUS_KM.min).max(RADIUS_KM.max).optional(),
  remote: z.array(z.enum(REMOTE_TYPES)).max(3).optional(),
  remoteCountry: z
    .array(z.string().regex(/^[A-Z]{2}$/))
    .max(10)
    .optional(),
  minPay: z.number().int().min(0).max(100_000_000).optional(),
  payCurrency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional(),
  seniority: z
    .array(z.string().regex(/^[a-z_]{1,24}$/))
    .max(10)
    .optional(),
  company: z.array(Id).max(20).optional(),
  tier: z.array(z.enum(SOURCE_TIERS)).max(4).optional(),
  postedWithin: z
    .number()
    .refine((n): n is (typeof POSTED_WITHIN_DAYS)[number] =>
      (POSTED_WITHIN_DAYS as readonly number[]).includes(n),
    )
    .optional(),
  sponsorship: z.enum(['stated_yes', 'not_ruled_out']).optional(),
  hideGhost: z.boolean().optional(),
}).refine((f) => (f.place === undefined) === (f.radiusKm === undefined), {
  error: 'A place and a radius go together',
  path: ['place'],
});
export type SavedSearchFilters = z.output<typeof SavedSearchFilters>;

const Name = z.string().trim().min(1).max(80);

export const SavedSearchCreate = strict({
  name: Name,
  filters: SavedSearchFilters,
  cadence: SavedSearchCadence.default('daily'),
  byEmail: z.boolean().default(false),
  byPush: z.boolean().default(false),
});
export type SavedSearchCreate = z.output<typeof SavedSearchCreate>;

export const SavedSearchPatch = strict({
  name: Name.optional(),
  filters: SavedSearchFilters.optional(),
  cadence: SavedSearchCadence.optional(),
  byEmail: z.boolean().optional(),
  byPush: z.boolean().optional(),
  paused: z.boolean().optional(),
}).refine((b) => Object.keys(b).length > 0, { error: 'Change at least one thing' });
export type SavedSearchPatch = z.output<typeof SavedSearchPatch>;

export const SavedSearchView = z.object({
  id: Id,
  name: z.string(),
  filters: SavedSearchFilters,
  cadence: SavedSearchCadence,
  byEmail: z.boolean(),
  byPush: z.boolean(),
  paused: z.boolean(),
  createdAt: z.iso.datetime(),
});
export type SavedSearchView = z.infer<typeof SavedSearchView>;

export const SavedSearchList = z.object({ items: z.array(SavedSearchView) });
export type SavedSearchList = z.infer<typeof SavedSearchList>;

export const savedSearchesList = defineContract({
  id: 'savedSearches.list',
  method: 'GET',
  path: '/v1/saved-searches',
  response: SavedSearchList,
  auth: AUTH,
});

export const savedSearchesCreate = defineContract({
  id: 'savedSearches.create',
  method: 'POST',
  path: '/v1/saved-searches',
  body: SavedSearchCreate,
  response: SavedSearchView,
  auth: AUTH,
});

export const savedSearchesPatch = defineContract({
  id: 'savedSearches.patch',
  method: 'PATCH',
  path: '/v1/saved-searches/:id',
  params: strict({ id: Id }),
  body: SavedSearchPatch,
  response: SavedSearchView,
  auth: AUTH,
});

export const savedSearchesDelete = defineContract({
  id: 'savedSearches.delete',
  method: 'DELETE',
  path: '/v1/saved-searches/:id',
  params: strict({ id: Id }),
  response: z.object({ deleted: z.boolean() }),
  auth: AUTH,
});
