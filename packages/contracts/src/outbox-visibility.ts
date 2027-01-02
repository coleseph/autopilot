import { z } from 'zod';

/**
 * T-975 D5: the reminder that visibility to employers ends soon. Step 1 is 7 days, step 2 is 1 day, step 3 is the notice that it has ended.
 * Built here with the trace carrier passed in, so `applications.ts` (which owns that carrier and the
 * payload table) stays under its line limit.
 */
export const visibilityEndingPayload = <T extends z.ZodType>(trace: T) =>
  z.object({ userId: z.uuid(), step: z.int().min(1).max(3), trace: trace.optional() }).strict();
