/** Where an application stands now, read without moving it. */
import type { ApplicationState } from '@autopilot/contracts';
import { desc, eq } from 'drizzle-orm';
import { applicationEvents, applications } from './schema/applying.js';
import type { Tx } from './tx.js';

export interface ApplicationHead {
  readonly state: ApplicationState;
  /** The most recent application_events row, if any. */
  readonly lastEvent: { readonly event: string; readonly actor: string } | null;
}

/** Current state and latest event of one application (idempotent workflow steps use this). */
export async function readApplicationHead(
  tx: Tx,
  applicationId: string,
): Promise<ApplicationHead | null> {
  const [row] = await tx
    .select({ state: applications.state })
    .from(applications)
    .where(eq(applications.id, applicationId));
  if (row === undefined) return null;
  const [last] = await tx
    .select({ event: applicationEvents.event, actor: applicationEvents.actor })
    .from(applicationEvents)
    .where(eq(applicationEvents.applicationId, applicationId))
    .orderBy(desc(applicationEvents.createdAt), desc(applicationEvents.id))
    .limit(1);
  return { state: row.state as ApplicationState, lastEvent: last ?? null };
}
