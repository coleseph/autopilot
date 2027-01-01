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
  /** T-1016: a rejection that waits for the summary. */
  'rejection',
  /** T-1016: the person's mailbox refused what we sent. */
  'refused',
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
  state: z.enum(['sorted', 'waiting', 'held', 'deleted', 'forwarded']),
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

/** What the person may say a reply really was. A sign-in code is never chosen: rules alone own it. */
export const JOB_MAIL_CORRECTIONS = [
  'interview_scheduling',
  'assessment_action',
  'rejection',
  'auto_ack',
  'recruiter_outreach',
  'other',
] as const;

/** T-1015 AC 5: "that was wrong". The earlier move of the application is undone, the new category applies. */
export type JobMailCorrection = (typeof JOB_MAIL_CORRECTIONS)[number];

export const jobMailCorrect = defineContract({
  id: 'jobMail.correct',
  method: 'POST',
  path: '/v1/job-mail/:id/wrong',
  params: strict({ id: Id }),
  body: strict({ category: z.enum(JOB_MAIL_CORRECTIONS) }),
  response: z.object({
    /** `kept`: the application had moved since, so it was left as it is. */
    application: z.enum(['reverted', 'moved', 'kept', 'none']),
    changed: z.boolean(),
  }),
  auth: AUTH,
});

/** Where employers' replies go (T-1017). `null` is the person's plain address; we then see no reply. */
export const REPLY_ADDRESS_CHOICES = ['application', 'forwarding'] as const;
export const ReplyAddress = z.object({
  /** False when this deployment has no mail domain yet: the page then says the choice is not open. */
  available: z.boolean(),
  choice: z.enum(REPLY_ADDRESS_CHOICES).nullable(),
  /** Our address for the person's applications. Their own data: shown to them, never logged. */
  applicationAddress: z.string().max(320).nullable(),
  /** The address their own rule sends to. */
  forwardingAddress: z.string().max(320).nullable(),
  /** The account's address with the tag `jobs`: the mail a person's own rule sends on. Null when not open. */
  jobsAddress: z.string().max(320).nullable(),
  /** Set when a new address of that kind cannot be made yet. */
  waitUntil: z.iso.datetime().nullable(),
  /** T-1016: rejections go on one by one, or wait for a weekly summary. */
  rejectionMail: z.enum(['forward', 'summary']),
  /** T-1016: why forwarding is paused (the mailbox refused, or the person marked a forward as spam), or null. */
  forwardingPausedFor: z.enum(['refused', 'complaint']).nullable(),
});
export type ReplyAddress = z.infer<typeof ReplyAddress>;

export const jobMailAddressGet = defineContract({
  id: 'jobMail.addressGet',
  method: 'GET',
  path: '/v1/job-mail/address',
  response: ReplyAddress,
  auth: AUTH,
});

/** Changing it changes new applications only; an application that is prepared keeps its address. */
export const jobMailAddressChoose = defineContract({
  id: 'jobMail.addressChoose',
  method: 'PUT',
  path: '/v1/job-mail/address',
  body: strict({ choice: z.enum(REPLY_ADDRESS_CHOICES).nullable() }),
  response: ReplyAddress,
  auth: AUTH,
});

/** The Gmail filter file of T-501, made for the person's +jobs address. It holds no mail and reads none. */
export const jobMailFilters = defineContract({
  id: 'jobMail.filters',
  method: 'GET',
  path: '/v1/job-mail/filters',
  response: z.object({ fileName: z.literal('mailFilters.xml'), xml: z.string().max(20_000) }),
  auth: AUTH,
});

/** T-1016 section 6: "send it to me". Held messages go on; at most 200 a day for each person. */
export const jobMailRelease = defineContract({
  id: 'jobMail.release',
  method: 'POST',
  path: '/v1/job-mail/release',
  body: strict({ ids: z.array(Id).min(1).max(50) }),
  response: z.object({ released: z.number().int().min(0).max(50) }),
  auth: AUTH,
});

export const REJECTION_MAIL_CHOICES = ['forward', 'summary'] as const;

/** T-1016: rejections that are sure enough go on one by one, or wait for a weekly summary. */
export const jobMailRejections = defineContract({
  id: 'jobMail.rejections',
  method: 'PUT',
  path: '/v1/job-mail/rejections',
  body: strict({ mode: z.enum(REJECTION_MAIL_CHOICES) }),
  response: z.object({ mode: z.enum(REJECTION_MAIL_CHOICES) }),
  auth: AUTH,
});

/** T-1016 section 7: the person ends a pause of forwarding (a refusing or complaining mailbox). */
export const jobMailResume = defineContract({
  id: 'jobMail.resume',
  method: 'POST',
  path: '/v1/job-mail/resume',
  body: strict({}),
  response: z.object({ resumed: z.literal(true) }),
  auth: AUTH,
});

/**
 * T-1017 (docs/design/T-1013.md section 8): set up Gmail's forwarding to our address. A set-up is open for
 * 30 minutes; Gmail's confirmation code, when it comes, is shown once to the person who started it.
 */
export const JobMailSetup = z.object({
  /** False when none is open (never started, ended, or the code was shown). */
  open: z.boolean(),
  expiresAt: z.iso.datetime().nullable(),
  /** The code has come and can be shown now. It is never part of this answer. */
  codeReady: z.boolean(),
  /** The code was shown already; it cannot be shown again. */
  shown: z.boolean(),
  /** The forwarding address Gmail is asked to forward to. */
  forwardingAddress: z.string().max(320).nullable(),
  /** The test message: not sent, sent and waiting, it came back ("works"), or 10 minutes passed without it. */
  test: z.enum(['none', 'sent', 'works', 'missing']),
});
export type JobMailSetup = z.infer<typeof JobMailSetup>;

export const jobMailSetupGet = defineContract({
  id: 'jobMail.setupGet',
  method: 'GET',
  path: '/v1/job-mail/setup',
  response: JobMailSetup,
  auth: AUTH,
});

/** Opens a set-up for the person's forwarding address (an earlier one ends). 404 until they have one. */
export const jobMailSetupStart = defineContract({
  id: 'jobMail.setupStart',
  method: 'POST',
  path: '/v1/job-mail/setup',
  body: strict({}),
  response: JobMailSetup,
  auth: AUTH,
});

/**
 * Shows Gmail's confirmation code, once, to the person whose set-up it is. The code is never stored in
 * the open, logged, or sent to a model (ADR-0043). 404 when there is none to show, or it was shown.
 */
export const jobMailSetupShow = defineContract({
  id: 'jobMail.setupShow',
  method: 'POST',
  path: '/v1/job-mail/setup/show',
  body: strict({}),
  response: z.object({ code: z.string().regex(/^[0-9]{6,12}$/u) }),
  auth: AUTH,
});

/**
 * "Send a test" (T-1017 AC 3): one message to the person's +jobs address through the notification path. When
 * its copy comes back through their rule the set-up says "works"; after 10 minutes it names the step missing.
 * One test a minute. 404 when no set-up is open.
 */
export const jobMailSetupTest = defineContract({
  id: 'jobMail.setupTest',
  method: 'POST',
  path: '/v1/job-mail/setup/test',
  body: strict({}),
  response: JobMailSetup,
  auth: AUTH,
});
