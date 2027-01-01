/**
 * T-964 D1: what a signed-out visitor's job page holds. A union keyed on the primary copy's tier, with
 * strict objects: only the two employer variants have a `description` field, so a crawled page cannot
 * carry one even by mistake (AC 1, the contracts layer; the database view and a check constraint are
 * the other two).
 */
import { z } from 'zod';

const Pay = z.strictObject({
  min: z.number().int().nonnegative().nullable(),
  max: z.number().int().nonnegative().nullable(),
  currency: z.string().min(1).max(8),
});

/** Where the same role was posted: `https:` only, shown as "Read the full description on <host>". */
const PostingLink = z.strictObject({
  tier: z.string().min(1).max(40),
  sourceName: z.string().min(1).max(120),
  url: z.url({ protocol: /^https$/u }).max(2000),
  lastSeenAt: z.iso.datetime().nullable(),
});

const Facts = {
  roleId: z.uuid(),
  title: z.string().min(1).max(300),
  company: z.strictObject({ id: z.uuid().nullable(), name: z.string().min(1).max(300) }),
  places: z.array(z.string().min(1).max(200)).max(20),
  remoteType: z.enum(['onsite', 'hybrid', 'remote']).nullable(),
  remoteCountries: z.array(z.string().length(2)).max(60),
  pay: Pay.nullable(),
  seniority: z.string().min(1).max(40).nullable(),
  sponsorship: z.enum(['stated_yes', 'stated_no', 'unknown']),
  firstListedAt: z.iso.datetime(),
  lastSeenAt: z.iso.datetime().nullable(),
  /** Catalogue skill names, never requirement text. */
  skills: z.array(z.string().min(1).max(80)).max(40),
  /** The template sentence from `publicSummary` (packages/core). */
  summary: z.string().min(1).max(600),
  postings: z.array(PostingLink).max(20),
};

export const PublicCrawledRolePage = z.strictObject({
  tier: z.enum(['company_site', 'job_board']),
  ...Facts,
});

export const PublicEmployerRolePage = z.strictObject({
  tier: z.enum(['employer_posted', 'employer_claimed']),
  ...Facts,
  description: z.string().min(1).max(60_000),
});

export const PublicRolePage = z.discriminatedUnion('tier', [
  PublicCrawledRolePage.extend({ tier: z.literal('company_site') }),
  PublicCrawledRolePage.extend({ tier: z.literal('job_board') }),
  PublicEmployerRolePage.extend({ tier: z.literal('employer_posted') }),
  PublicEmployerRolePage.extend({ tier: z.literal('employer_claimed') }),
]);
export type PublicRolePage = z.infer<typeof PublicRolePage>;
