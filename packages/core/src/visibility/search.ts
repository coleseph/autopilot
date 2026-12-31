/**
 * The employer's search filters (T-975 D4 and D7). A closed shape: only these keys, at most ten values
 * each, and every filter narrows. There is no "without" and no "not in", so a search cannot isolate a
 * person by subtracting one group from another (AC 3). `employer_search_cards` checks the same
 * shape again inside the database.
 */
import { z } from 'zod';
import { isSkillKey, LEVEL_BANDS, WORK_MODES } from './card.js';

export const SEARCH_MAX_VALUES = 10;
export const SEARCH_PAGE_SIZE = 25;
/** Distinct filter sets an organisation may run in a day (rate class `employer_search`). */
export const SEARCH_DAILY_BUDGET = 40;

const REGION = /^[A-Za-z0-9_-]{1,40}(\/[A-Za-z0-9_-]{1,40}){0,2}$/;
const many = <T extends z.ZodType>(item: T) => z.array(item).min(1).max(SEARCH_MAX_VALUES);

export const SearchFilters = z
  .strictObject({
    roleFamilies: many(z.uuid()).optional(),
    levelBands: many(z.enum(LEVEL_BANDS)).optional(),
    skills: many(z.string().refine(isSkillKey, 'not a skill key')).optional(),
    regions: many(z.string().regex(REGION)).optional(),
    workModes: many(z.enum(WORK_MODES)).optional(),
  })
  .refine((f) => Object.values(f).some((v) => v !== undefined), 'at least one filter');
export type SearchFilters = z.infer<typeof SearchFilters>;

export const COUNT_BUCKETS = ['under_10', '10_24', '25_49', '50_99', '100_plus'] as const;
export type CountBucket = (typeof COUNT_BUCKETS)[number];

export function countBucket(count: number): CountBucket {
  if (count < 10) return 'under_10';
  if (count < 25) return '10_24';
  if (count < 50) return '25_49';
  return count < 100 ? '50_99' : '100_plus';
}

/** What an organisation sees of one card. The id is the organisation's own (D3), never the stored one. */
export const SearchCard = z.strictObject({
  id: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
  roleFamilyId: z.uuid(),
  levelBand: z.enum(LEVEL_BANDS),
  skills: z.array(z.string()).max(5),
  region: z.string().nullable(),
  workModes: z.array(z.enum(WORK_MODES)),
  relocationOk: z.boolean().nullable(),
  activeThisMonth: z.boolean().nullable(),
});
export type SearchCard = z.infer<typeof SearchCard>;

export const SearchResult = z.strictObject({
  countBucket: z.enum(COUNT_BUCKETS),
  page: z.number().int().min(0),
  cards: z.array(SearchCard).max(SEARCH_PAGE_SIZE),
});
export type SearchResult = z.infer<typeof SearchResult>;
