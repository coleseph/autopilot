import { z } from 'zod';
import { Id, strict } from '../common';
import { defineContract, withMobile } from '../route';

/**
 * Report a posting (CO-16 part 1, TM-DSC-02). The reason is a closed list and the note is plain
 * user text of at most 500 characters. A report hides the posting for the reporting user, counts
 * once per user per job, and flags the posting for review when `POSTING_REPORT_FLAG_AT` distinct
 * users have reported it. Nothing is deleted automatically.
 */
export const POSTING_REPORT_REASONS = [
  'scam',
  'fake_company',
  'asks_for_payment',
  'other',
] as const;
export type PostingReportReason = (typeof POSTING_REPORT_REASONS)[number];

export const POSTING_REPORT_NOTE_MAX = 500;
/** Distinct reporting users that flag a posting for review (k = 3). */
export const POSTING_REPORT_FLAG_AT = 3;

export const postingsReport = defineContract({
  id: 'postings.report',
  method: 'POST',
  path: '/v1/jobs/:jobId/report',
  params: strict({ jobId: Id }),
  body: strict({
    reason: z.enum(POSTING_REPORT_REASONS),
    note: z.string().trim().min(1).max(POSTING_REPORT_NOTE_MAX).optional(),
  }),
  response: z.object({
    jobId: Id,
    reported: z.literal(true),
    /** False when this user had already reported the posting (the call is idempotent). */
    created: z.boolean(),
  }),
  auth: withMobile({ kind: 'owner', audiences: ['web'], resource: 'job', idParam: 'jobId' }),
  rateLimit: 'report',
});
