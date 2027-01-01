import { z } from 'zod';
import { strict } from '../common';
import { defineContract, type AuthPolicy } from '../route';

/**
 * Honest signals for people who need sponsorship (T-855, F-82). A public, dated history from the US
 * Department of Labor's disclosure files: how many certified filings an employer had, for which kinds of
 * role, in which year. It is history and not a promise. The match of a posting's company to an employer is
 * conservative and a wrong one can be reported; a reported pair shows nothing until it is checked.
 * Never used to rank a person and never sent to a model.
 */
const AUTH: AuthPolicy = { kind: 'authenticated', audiences: ['web'] };

export const SPONSORSHIP_COMPANY_MAX = 200;

export const SponsorshipYear = z.object({
  year: z.number().int(),
  certified: z.number().int().positive(),
  kinds: z.array(z.object({ label: z.string(), count: z.number().int().positive() })).max(3),
  fileName: z.string(),
  /** The Department's own page for the file. */
  fileUrl: z.url(),
});
export type SponsorshipYear = z.infer<typeof SponsorshipYear>;

export const SponsorshipSignal = z.object({
  employerId: z.string().max(300),
  /** The name as the file writes it, so the person can see what was matched. */
  employerName: z.string(),
  /** Newest year first. */
  years: z.array(SponsorshipYear).min(1).max(10),
});
export type SponsorshipSignal = z.infer<typeof SponsorshipSignal>;

/** `signal` is null when nothing was matched, the match is not sure, or it was reported and waits for a check. */
export const SponsorshipAnswer = z.object({ signal: SponsorshipSignal.nullable() });
export type SponsorshipAnswer = z.infer<typeof SponsorshipAnswer>;

export const sponsorshipGet = defineContract({
  id: 'sponsorship.get',
  method: 'GET',
  path: '/v1/sponsorship',
  query: strict({ company: z.string().trim().min(1).max(SPONSORSHIP_COMPANY_MAX) }),
  response: SponsorshipAnswer,
  auth: AUTH,
});

export const sponsorshipReport = defineContract({
  id: 'sponsorship.report',
  method: 'POST',
  path: '/v1/sponsorship/report',
  body: strict({
    company: z.string().trim().min(1).max(SPONSORSHIP_COMPANY_MAX),
    employerId: z.string().min(1).max(300),
  }),
  response: z.object({ hidden: z.literal(true) }),
  auth: AUTH,
  rateLimit: 'report',
});
