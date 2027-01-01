/**
 * SES's words about a forward (T-1016 section 4, 9): one queue message holds one event, possibly
 * wrapped by SNS. SES puts up to 10 KB of the headers and the recipient into each event, so this
 * reader keeps only the kind, the two tags and the few fields the table needs. Everything else is
 * dropped on the spot and never logged. Nothing here throws on hostile input: an event it cannot
 * read is `null`, and the caller counts and deletes it.
 */
import type { SesEvent } from '@autopilot/inbox';
import { z } from 'zod';

const Tag = z.array(z.string().max(64)).min(1).max(2);
const Event = z.object({
  eventType: z.enum(['Send', 'Delivery', 'DeliveryDelay', 'Bounce', 'Reject', 'Complaint']),
  mail: z.object({ tags: z.object({ forward: Tag, try: Tag }).loose() }).loose(),
  bounce: z
    .object({
      bounceType: z.enum(['Transient', 'Permanent', 'Undetermined']),
      bounceSubType: z.string().max(64),
    })
    .partial()
    .loose()
    .optional(),
});
const Envelope = z.object({ Message: z.string().max(200_000) }).loose();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export interface ReadEvent {
  readonly messageId: string;
  readonly event: SesEvent;
}

export function readSesEvent(body: string, now: Date): ReadEvent | null {
  let json: unknown;
  try {
    json = JSON.parse(body);
    const wrapped = Envelope.safeParse(json);
    if (wrapped.success) json = JSON.parse(wrapped.data.Message);
  } catch {
    return null;
  }
  const parsed = Event.safeParse(json);
  if (!parsed.success) return null;
  const { eventType, mail, bounce } = parsed.data;
  const id = mail.tags.forward[0] ?? '';
  const n = Number(mail.tags.try[0]);
  if (!UUID.test(id) || !Number.isInteger(n) || n < 1 || n > 1_000) return null;
  const base = { try: n, at: now } as const;
  if (eventType === 'Bounce')
    return {
      messageId: id,
      event: {
        kind: 'Bounce',
        ...base,
        type: bounce?.bounceType ?? 'Undetermined',
        subType: bounce?.bounceSubType ?? '',
      },
    };
  return { messageId: id, event: { kind: eventType, ...base } };
}
