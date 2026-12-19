/**
 * Email classification fallback (T-502). Rules in packages/inbox decide first; this route runs only
 * when they cannot. Sonnet 5.5 at low effort, no tools, enum-only output (TM-INB-04).
 *
 * Inputs are a minimized excerpt built by packages/inbox (addresses, long numbers and URL paths
 * removed; verification-code mail never reaches a model). The excerpt is third-party mail about the
 * user, so it is S2 and untrusted; it is never stored, and the response is never cached.
 */
import * as z from 'zod/v4';
import { loadPrompt } from '../prompts.js';
import { defineLlmRoute } from '../route.js';

export const EMAIL_CATEGORIES = [
  'interview_scheduling',
  'assessment_action',
  'rejection',
  'auto_ack',
  'recruiter_outreach',
  'verification_code',
  'other',
] as const;
export const EmailCategory = z.enum(EMAIL_CATEGORIES);
export type EmailCategory = z.infer<typeof EmailCategory>;

export const ClassifyEmailOutput = z.strictObject({
  category: EmailCategory,
  confidence: z.number().min(0).max(1),
});
export type ClassifyEmailOutput = z.infer<typeof ClassifyEmailOutput>;

export const classifyEmail = defineLlmRoute({
  name: 'classifyEmail',
  prompt: loadPrompt('classify-email'),
  fields: {
    senderDomain: {
      schema: z.string().min(1).max(253),
      source: { column: 'email_events.sender_domain' },
    },
    senderAuthenticated: {
      schema: z.boolean(),
      source: { derived: 'DMARC/DKIM result for the From domain', cls: 'S1' },
    },
    subject: {
      schema: z.string().max(300),
      source: { derived: 'minimized email subject (not stored)', cls: 'S2', untrusted: true },
    },
    body: {
      schema: z.string().max(2_000),
      source: { derived: 'minimized email body excerpt (not stored)', cls: 'S2', untrusted: true },
    },
  },
  output: ClassifyEmailOutput,
  cache: 'none',
  injectionSet: 'classify-email.json',
});
