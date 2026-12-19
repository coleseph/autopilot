/**
 * Reads for the agent actions API (T-604 part 9c). Separate from `agents.ts`, which holds the
 * approval writes. Runs in the user's own transaction, so RLS scopes every row to them.
 */
import { and, desc, eq } from 'drizzle-orm';
import { agentActions, agentRuns, outboundDrafts } from './schema/index.js';
import type { Tx } from './tx.js';

export interface AgentActionRow {
  readonly id: string;
  readonly agentType: string;
  readonly kind: string;
  readonly status: string;
  readonly createdAt: Date;
  readonly channel: string | null;
  readonly recipientName: string | null;
  /** The raw address. Callers mask it unless they are building the mailto handoff. */
  readonly recipientEmail: string | null;
  readonly subject: string | null;
  readonly body: string | null;
}

/** The user's actions, newest first. */
export async function listAgentActions(
  tx: Tx,
  userId: string,
  limit = 50,
  offset = 0,
): Promise<AgentActionRow[]> {
  return tx
    .select({
      id: agentActions.id,
      agentType: agentRuns.agentType,
      kind: agentActions.kind,
      status: agentActions.status,
      createdAt: agentActions.createdAt,
      channel: outboundDrafts.channel,
      recipientName: outboundDrafts.recipientName,
      recipientEmail: outboundDrafts.recipientEmail,
      subject: outboundDrafts.subject,
      body: outboundDrafts.body,
    })
    .from(agentActions)
    .innerJoin(agentRuns, eq(agentRuns.id, agentActions.runId))
    .leftJoin(outboundDrafts, eq(outboundDrafts.id, agentActions.draftId))
    .where(eq(agentActions.userId, userId))
    .orderBy(desc(agentActions.createdAt), desc(agentActions.id))
    .limit(Math.min(Math.max(limit, 1), 101))
    .offset(offset);
}

export async function agentActionOwned(tx: Tx, userId: string, actionId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: agentActions.id })
    .from(agentActions)
    .where(and(eq(agentActions.id, actionId), eq(agentActions.userId, userId)))
    .limit(1);
  return row !== undefined;
}
