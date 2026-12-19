/**
 * The `agent.outreach.contacts_found` audit event (T-604 section 11). The audit catalog is a closed
 * enum with no payload, so the row says only that a run looked for contacts, for which run and user.
 * The counts (jobs considered, found, stored, over the weekly cap, drafted, suppressed, rejected)
 * go to the structured log, one `count` line each: no name, address, company or page text is ever in either.
 */
import type { DataAccess } from '@autopilot/db';
import { writeAudit, type Logger } from '@autopilot/observability';
import type { OutreachRunEvent } from './plan.js';

export interface OutreachRecorderDeps {
  readonly db: Pick<DataAccess, 'withUserTx'>;
  readonly logger?: Logger;
}

export function createOutreachRecorder(
  deps: OutreachRecorderDeps,
): (userId: string, runId: string, event: OutreachRunEvent) => Promise<void> {
  return async (userId, runId, event) => {
    await deps.db.withUserTx(userId, (tx) =>
      writeAudit(tx, {
        userId,
        actor: `agent:${runId}`,
        action: 'agent.outreach.contacts_found',
        target: { type: 'agent_run', id: runId },
        reason: 'user_request',
      }),
    );
    for (const [name, count] of Object.entries(event) as [string, number][]) {
      deps.logger?.info('outreach.run.count', { event: name, count, userId });
    }
  };
}
