/**
 * Discovery source contracts (T-301, doc 04 section 5, ADR-0010).
 *
 * Terms flags travel with every job: a job row copies the flags of the source it
 * came from, so later stages (matching, lanes, retention) can honour the source's
 * terms without a join. The database pins the required keys (migration 0008).
 */
import { z } from 'zod';

export const SOURCE_KEY = /^[a-z][a-z0-9_]{1,39}$/;

export const SOURCE_ACCESS = ['public_api', 'public_board', 'crawl', 'licensed'] as const;

export const TermsFlagsSchema = z
  .object({
    /** Schema version of this object. */
    v: z.literal(1),
    /** job_sources.key this flag set belongs to. */
    source: z.string().regex(SOURCE_KEY),
    /** How we read the source: public JSON API, public board page, crawl, or a licensed feed. */
    access: z.enum(SOURCE_ACCESS),
    /** manual_only keeps the source's jobs out of the One-tap and Auto lanes (e.g. Workday, D-10). */
    automatedApply: z.enum(['allowed', 'manual_only']),
    /** The source's terms ask us to credit it wherever its postings are shown. */
    attributionRequired: z.boolean(),
    /** How long raw payloads from this source may be kept (job_raw). */
    rawRetentionDays: z.number().int().min(0).max(365),
    /** Date someone last reviewed the source's terms (ISO date). */
    reviewedAt: z.iso.date(),
  })
  .strict();
export type TermsFlags = z.infer<typeof TermsFlagsSchema>;

/** ATS families the resolver recognises. */
export const ATS_KINDS = ['greenhouse', 'lever', 'ashby'] as const;
export const AtsKindSchema = z.enum(ATS_KINDS);
export type AtsKind = z.infer<typeof AtsKindSchema>;
/** Where a send can go without a person: an outside system, or a job written in the app (T-969). */
export const SendSystemSchema = z.enum([...ATS_KINDS, 'autopilot']);
export type SendSystem = z.infer<typeof SendSystemSchema>;

/** Sites we never fetch or automate (brief, ADR-0011). */
export const AGGREGATOR_SITES = ['linkedin', 'indeed', 'glassdoor'] as const;
export type AggregatorSite = (typeof AGGREGATOR_SITES)[number];

/** Credit the CC BY 4.0 company directory asks for wherever its data is shown (T-304, T-951). */
export const DIRECTORY_ATTRIBUTION_TAG = 'lastround-directory-cc-by-4.0';
export const DIRECTORY_ATTRIBUTION =
  'ATS company directory by LastRound AI, licensed CC BY 4.0 (https://datahub.io/lastroundai-hiring-data/lastroundai-hiring-data/ats-directory)';

/**
 * T-828 D1: why a board's listing failed, the closed list. `crawlFailReason` (packages/sources) is
 * the only function that makes one; the database repeats the list as a check constraint.
 */
export const CRAWL_FAIL_REASONS = [
  'board_not_found',
  'refused',
  'rate_limited',
  'http_4xx',
  'http_5xx',
  'http_other',
  'timeout',
  'dns',
  'connection',
  'tls',
  'bad_redirect',
  'address_refused',
  'too_large',
  'not_json',
  'shape_unreadable',
  'shape_changed',
  'no_connector',
  'unexpected',
] as const;
export type CrawlFailReason = (typeof CRAWL_FAIL_REASONS)[number];
