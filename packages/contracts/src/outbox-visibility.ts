import { z } from 'zod';

/**
 * T-975 D5: the reminder that visibility to employers ends soon. Step 1 is 7 days, step 2 is 1 day.
 * Built here with the trace carrier passed in, so `applications.ts` (which owns that carrier and the
 * payload table) stays under its line limit.
 */
export const visibilityEndingPayload = <T extends z.ZodType>(trace: T) =>
  z.object({ userId: z.uuid(), step: z.int().min(1).max(2), trace: trace.optional() }).strict();
