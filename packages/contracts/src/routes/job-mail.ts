import { z } from 'zod';
import { Id, Page, PageQuery, strict } from '../common';
import { defineContract, type AuthPolicy } from '../route';

/**
 * Employers' replies that came to an address of ours (T-1015, docs/design/T-1013.md sections 3.5 and 5).
 * A row says what a message was (category, sender's domain, time) and where it stands. It carries no
 * subject, sender address or text, and never a sign-in code or a link: the store holds none of them.
 */
const AUTH: AuthPolicy = { kind: 'authenticated', audiences: ['web'] };

/** What the person should do with the row: the first group needs them, rejections are kept quiet. */
export const JOB_MAIL_GROUPS = ['needs_you', 'other', 'rejections', 'sign_in'] as const;
export const JobMailGroup = z.enum(JOB_MAIL_GROUPS);
export type JobMailGroup = z.infer<typeof JobMailGroup>;

export const JOB_MAIL_HELD_REASONS = [
  'spam',
  'virus',
  'old_address',
  'too_many',
  'one_sender',
  'unhandled',
] as const;

export const JobMailItem = z.object({
  id: Id,
  group: JobMailGroup,
  /** The classifier's category; null for a message that was never sorted. */
  category: z
    .string()
    .regex(/^[a-z][a-z_]{0,40}$/)
    .nullable(),
  senderDomain: z.string().max(255).nullable(),
  receivedAt: z.iso.datetime(),
  /** `sorted`: nothing of the message is kept here. `waiting`: on its way to the person's inbox. */
  state: z.enum(['sorted', 'waiting', 'held', 'deleted']),
  heldReason: z.enum(JOB_MAIL_HELD_REASONS).nullable(),
  /** Which kind of address it came to: ours (`application`) or the person's own rule (`forwarding`). */
  way: z.enum(['application', 'forwarding']),
  applicationId: Id.nullable(),
  /** When the person was told that the message is held; null until then. */
  toldAt: z.iso.datetime().nullable(),
  /** The text can be opened now: a copy was made and the 7 days have not passed. */
  readable: z.boolean(),
});
export type JobMailItem = z.infer<typeof JobMailItem>;

export const jobMailList = defineContract({
  id: 'jobMail.list',
  method: 'GET',
  path: '/v1/job-mail',
  query: PageQuery,
  response: Page(JobMailItem),
  auth: AUTH,
});

/**
 * One message opened as plain text (T-1015 part 2). Only for 7 days after it arrived, for way 1 mail that had a
 * copy made, and only to the person it came for. Nothing here is a link, an image or HTML: the sender's address
 * and every address in the text are text, and the page must show them as text.
 */
export const JobMailText = z.object({
  id: Id,
  fromName: z.string().max(500),
  fromAddress: z.string().max(320),
  subject: z.string().max(1000),
  text: z.string().max(110_000),
  receivedAt: z.iso.datetime(),
  /** The last moment the text can be opened; after it the row says only what the message was. */
  readableUntil: z.iso.datetime(),
});
export type JobMailText = z.infer<typeof JobMailText>;

export const jobMailOpen = defineContract({
  id: 'jobMail.open',
  method: 'GET',
  path: '/v1/job-mail/:id',
  params: strict({ id: Id }),
  response: JobMailText,
  auth: AUTH,
});
