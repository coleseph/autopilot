import type { ApplicationEvent } from '@autopilot/contracts';
import { sql, type SQL } from 'drizzle-orm';

/**
 * `applications.submitted_at` moves with the state (T-952): caps, the check against a second
 * application to one role, usage and route health read it. The time is the transaction's, like the
 * event's.
 */
export function sentTimeOf(event: ApplicationEvent): { submittedAt?: SQL | null } {
  if (event === 'submit_succeeded' || event === 'mark_submitted_manually')
    return { submittedAt: sql`now()` };
  return event === 'undo_observed_submit' ? { submittedAt: null } : {};
}
