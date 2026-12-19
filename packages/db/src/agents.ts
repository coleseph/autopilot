/**
 * Repository for agent runs, actions and drafts (T-607). Every function runs in the user's own
 * transaction (withUserTx), so RLS scopes it to that user. The agent_actions trigger (migration
 * 0009) is the backstop: actions start pending_approval, need a running run of the same user,
 * and reach executed only through approved.
 */
import { randomUUID } from 'node:crypto';
import { and, eq, gte, inArray, sql } from 'drizzle-orm';
import { agentActions, agentRuns, outboundDrafts } from './schema/index.js';
import type { Tx } from './tx.js';

export interface AgentRunInsert {
  readonly userId: string;
  readonly agentType: string;
  readonly budget: Readonly<Record<string, number>>;
  readonly startedAt: Date;
  /** The user request's outbox key (`agentRunKey`). A second insert with it returns the first run. */
  readonly requestKey?: string | undefined;
}

export interface AgentRunCreated {
  readonly id: string;
  /** True when a run with this request key already existed; nothing was inserted. */
  readonly existing: boolean;
}

export async function insertAgentRun(tx: Tx, row: AgentRunInsert): Promise<AgentRunCreated> {
  const { requestKey, ...rest } = row;
  const out = await tx
    .insert(agentRuns)
    .values({
      ...rest,
      budget: { ...row.budget },
      status: 'running',
      requestKey: requestKey ?? null,
    })
    .onConflictDoNothing({
      target: [agentRuns.userId, agentRuns.requestKey],
      where: sql`request_key is not null`,
    })
    .returning({ id: agentRuns.id });
  const id = out[0]?.id;
  if (id !== undefined) return { id, existing: false };
  // Only a request key can conflict; the run it names belongs to this user (RLS and the key).
  const prior =
    requestKey === undefined
      ? []
      : await tx
          .select({ id: agentRuns.id })
          .from(agentRuns)
          .where(and(eq(agentRuns.userId, row.userId), eq(agentRuns.requestKey, requestKey)))
          .limit(1);
  const existing = prior[0]?.id;
  if (existing === undefined) throw new Error('agent run insert returned no id');
  return { id: existing, existing: true };
}

/** Ends a running run. A kill also expires the run's pending and approved actions. */
export async function endAgentRun(
  tx: Tx,
  runId: string,
  end: { status: string; endedAt: Date; killedBy?: string },
): Promise<boolean> {
  const out = await tx
    .update(agentRuns)
    .set({ status: end.status, endedAt: end.endedAt, killedBy: end.killedBy ?? null })
    .where(and(eq(agentRuns.id, runId), eq(agentRuns.status, 'running')))
    .returning({ id: agentRuns.id });
  if (out.length === 0) return false;
  if (end.status === 'killed') await expireRunActions(tx, runId);
  return true;
}

export async function expireRunActions(tx: Tx, runId: string): Promise<number> {
  const out = await tx
    .update(agentActions)
    .set({ status: 'expired' })
    .where(
      and(
        eq(agentActions.runId, runId),
        inArray(agentActions.status, ['pending_approval', 'approved']),
      ),
    )
    .returning({ id: agentActions.id });
  return out.length;
}

export interface PendingActionInsert {
  readonly userId: string;
  readonly runId: string;
  readonly kind: string;
  /** Recipient or destination, normalized (lowercased email, "linkedin:feed"). */
  readonly target: string | null;
  readonly draft: {
    readonly channel: string;
    readonly recipientName: string | null;
    readonly recipientEmail: string | null;
    readonly subject: string | null;
    readonly body: string;
    readonly factIds: readonly string[];
  };
}

/** Inserts the action (pending_approval) and its draft. Returns the action id. */
export async function insertPendingAction(tx: Tx, row: PendingActionInsert): Promise<string> {
  const draftId = randomUUID();
  const out = await tx
    .insert(agentActions)
    .values({
      userId: row.userId,
      runId: row.runId,
      kind: row.kind,
      target: row.target,
      draftId,
      status: 'pending_approval',
    })
    .returning({ id: agentActions.id });
  const actionId = out[0]?.id;
  if (actionId === undefined) throw new Error('agent action insert returned no id');
  await tx.insert(outboundDrafts).values({
    id: draftId,
    userId: row.userId,
    actionId,
    channel: row.draft.channel,
    recipientName: row.draft.recipientName,
    recipientEmail: row.draft.recipientEmail,
    subject: row.draft.subject,
    body: row.draft.body,
    factIds: [...row.draft.factIds],
  });
  return actionId;
}

export interface AgentActionView {
  readonly id: string;
  readonly runId: string;
  readonly kind: string;
  readonly target: string | null;
  readonly status: string;
  readonly createdAt: Date;
  readonly agentType: string;
  readonly runStatus: string;
  readonly draft: {
    readonly channel: string;
    readonly recipientEmail: string | null;
    readonly subject: string | null;
    readonly body: string | null;
  } | null;
}

export async function getAgentAction(tx: Tx, actionId: string): Promise<AgentActionView | null> {
  const rows = await tx
    .select({
      id: agentActions.id,
      runId: agentRuns.id,
      kind: agentActions.kind,
      target: agentActions.target,
      status: agentActions.status,
      createdAt: agentActions.createdAt,
      agentType: agentRuns.agentType,
      runStatus: agentRuns.status,
      channel: outboundDrafts.channel,
      recipientEmail: outboundDrafts.recipientEmail,
      subject: outboundDrafts.subject,
      body: outboundDrafts.body,
    })
    .from(agentActions)
    .innerJoin(agentRuns, eq(agentRuns.id, agentActions.runId))
    .leftJoin(outboundDrafts, eq(outboundDrafts.id, agentActions.draftId))
    .where(eq(agentActions.id, actionId))
    .limit(1);
  const r = rows[0];
  if (r === undefined) return null;
  return {
    id: r.id,
    runId: r.runId,
    kind: r.kind,
    target: r.target,
    status: r.status,
    createdAt: r.createdAt,
    agentType: r.agentType,
    runStatus: r.runStatus,
    draft:
      r.channel === null
        ? null
        : {
            channel: r.channel,
            recipientEmail: r.recipientEmail,
            subject: r.subject,
            body: r.body,
          },
  };
}

export interface ApprovalCounts {
  readonly approvalsInSession: number;
  readonly approvedThisWeek: number;
  readonly recipientContactedRecently: boolean;
}

export async function approvalCounts(
  tx: Tx,
  q: {
    userId: string;
    sessionId: string;
    agentType: string;
    weekStart: Date;
    target: string | null;
    cooldownStart: Date;
  },
): Promise<ApprovalCounts> {
  const a = agentActions;
  const done = inArray(a.status, ['approved', 'executed']);
  const [session] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(a)
    .where(and(eq(a.userId, q.userId), eq(a.approvedSessionId, q.sessionId)));
  const [week] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(a)
    .innerJoin(agentRuns, eq(agentRuns.id, a.runId))
    .where(
      and(
        eq(a.userId, q.userId),
        eq(agentRuns.agentType, q.agentType),
        done,
        gte(a.approvedAt, q.weekStart),
      ),
    );
  let recent = false;
  if (q.target !== null) {
    const [r] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(a)
      .where(
        and(
          eq(a.userId, q.userId),
          eq(a.target, q.target),
          done,
          gte(a.approvedAt, q.cooldownStart),
        ),
      );
    recent = (r?.n ?? 0) > 0;
  }
  return {
    approvalsInSession: session?.n ?? 0,
    approvedThisWeek: week?.n ?? 0,
    recipientContactedRecently: recent,
  };
}

/** pending_approval -> approved, recording the session. False when it was not pending. */
export async function markActionApproved(
  tx: Tx,
  actionId: string,
  at: { sessionId: string; now: Date },
): Promise<boolean> {
  const out = await tx
    .update(agentActions)
    .set({ status: 'approved', approvedAt: at.now, approvedSessionId: at.sessionId })
    .where(and(eq(agentActions.id, actionId), eq(agentActions.status, 'pending_approval')))
    .returning({ id: agentActions.id });
  return out.length === 1;
}

export async function markActionRejected(tx: Tx, actionId: string): Promise<boolean> {
  const out = await tx
    .update(agentActions)
    .set({ status: 'rejected' })
    .where(and(eq(agentActions.id, actionId), eq(agentActions.status, 'pending_approval')))
    .returning({ id: agentActions.id });
  return out.length === 1;
}

/** approved -> executed. False when it was not approved. */
export async function markActionExecuted(tx: Tx, actionId: string, now: Date): Promise<boolean> {
  const out = await tx
    .update(agentActions)
    .set({ status: 'executed', executedAt: now })
    .where(and(eq(agentActions.id, actionId), eq(agentActions.status, 'approved')))
    .returning({ id: agentActions.id });
  return out.length === 1;
}
