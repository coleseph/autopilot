import { z } from 'zod';

/**
 * T-837 part 2e: the reminder that an event a person registered for starts soon. Ids and the kind of
 * reminder only. Built here with the trace carrier passed in, so `applications.ts` stays under its
 * line limit.
 */
export const eventReminderPayload = <T extends z.ZodType>(trace: T) =>
  z
    .object({
      userId: z.uuid(),
      eventId: z.uuid(),
      kind: z.enum(['week', 'day', 'hour']),
      trace: trace.optional(),
    })
    .strict();
