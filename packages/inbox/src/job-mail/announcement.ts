/**
 * What SES says about a message it stored (T-1013 section 3.3 step 1): its own checks, the envelope and
 * the first 10 KB of headers. SES's word is read here and never in the message, where a sender can
 * write anything.
 */
import { z } from 'zod/v4';
import type { GateMail } from './gate.js';

const Check = z.object({ status: z.enum(['PASS', 'FAIL', 'GRAY', 'PROCESSING_FAILED']) });

export const Announcement = z.object({
  notificationType: z.literal('Received'),
  receipt: z.object({
    timestamp: z.iso.datetime(),
    recipients: z.array(z.string().max(1_000)).max(100),
    spamVerdict: Check,
    virusVerdict: Check,
    spfVerdict: Check,
    dmarcVerdict: Check,
    dkimVerdict: Check.optional(),
    action: z.object({ type: z.literal('S3'), objectKey: z.string().min(1).max(1_024) }),
  }),
  mail: z.object({
    messageId: z.string().min(1).max(200),
    source: z.string().max(1_000),
    headersTruncated: z.boolean(),
    headers: z.array(z.object({ name: z.string(), value: z.string() })),
  }),
});
export type Announcement = z.infer<typeof Announcement>;

export const gateMailOf = (a: Announcement): GateMail => ({
  envelopeFrom: a.mail.source,
  headers: a.mail.headers,
  headersTruncated: a.mail.headersTruncated,
  spfPass: a.receipt.spfVerdict.status === 'PASS',
});

/** Our name for SES's own answer, in the form the classifier reads. Never taken from a header. */
export const SES_AUTHSERV_ID = 'ses-verdict.invalid';

/**
 * Only DMARC says that the domain in From stands behind the message. It also holds for a forwarded copy,
 * where SPF fails by nature and the employer's DKIM signature carries it. A domain without a DMARC
 * record (GRAY) counts as less trusted: DKIM alone names no domain in SES's answer.
 */
export function authenticationResults(a: Announcement, senderDomain: string | null): string[] {
  if (senderDomain === null || a.receipt.dmarcVerdict.status !== 'PASS') return [];
  return [`${SES_AUTHSERV_ID}; dmarc=pass header.from=${senderDomain}`];
}
