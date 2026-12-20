/**
 * Agent wiring for the workers (T-604). The approval path (`approveAction`, `executeAction`) runs in
 * the API, which builds its own deps with the transaction-scoped kill switch (T-701); no worker path
 * approves or executes actions, so only the outreach recorder lives here.
 */
import { createOutreachRecorder } from '@autopilot/agents';
import type { DataAccess } from '@autopilot/db';
import type { Logger } from '@autopilot/observability';

/** The `OutreachDeps.record` callback: the `agent.outreach.contacts_found` audit row and counts. */
export function createOutreachRecord(opts: { readonly db: DataAccess; readonly logger?: Logger }) {
  return createOutreachRecorder({
    db: opts.db,
    ...(opts.logger === undefined ? {} : { logger: opts.logger }),
  });
}
