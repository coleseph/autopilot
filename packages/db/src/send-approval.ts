/**
 * Send approval storage (T-955, docs/design/T-955.md sections 4 and 12). One current row per user plus the
 * profiles it covers. Every function runs in the caller's user transaction, so a change and its audit
 * row commit together. Nothing here knows the current text version or what widens: callers pass the
 * version, and compareScope (packages/core) decides widening before anything is written.
 *
 * `lockSendApproval` takes the row lock the send check and the `submit_intent` write share (review
 * condition 1): withdraw and narrow update the same row, so they serialise against a click.
 */
import type { SendAnswerGroup, SendApprovalClient, SendScope } from '@autopilot/contracts';
import { and, eq, inArray } from 'drizzle-orm';
import { companies, profiles, sendApprovalProfiles, sendApprovals } from './schema/index.js';
import type { Tx } from './tx.js';

export interface SendApprovalStored {
  readonly approvalId: string;
  readonly status: 'active' | 'withdrawn';
  readonly textVersion: number;
  readonly scope: SendScope;
  readonly grantedAt: Date;
  readonly changedAt: Date;
  readonly withdrawnAt: Date | null;
  readonly grantedClient: SendApprovalClient;
}

type Row = typeof sendApprovals.$inferSelect;

async function profileIdsOf(tx: Tx, userId: string): Promise<string[]> {
  const rows = await tx
    .select({ id: sendApprovalProfiles.profileId })
    .from(sendApprovalProfiles)
    .where(eq(sendApprovalProfiles.userId, userId));
  return rows.map((r) => r.id).sort();
}

async function assemble(tx: Tx, row: Row): Promise<SendApprovalStored> {
  return {
    approvalId: row.approvalId,
    status: row.status as 'active' | 'withdrawn',
    textVersion: row.textVersion,
    scope: {
      profileIds: await profileIdsOf(tx, row.userId),
      dailyLimit: row.dailyLimit,
      minFit: row.minFit,
      excludedCompanyIds: [...row.excludedCompanyIds].sort(),
      answerGroups: row.answerGroups as SendAnswerGroup[],
    },
    grantedAt: row.grantedAt,
    changedAt: row.changedAt,
    withdrawnAt: row.withdrawnAt,
    grantedClient: row.grantedClient as SendApprovalClient,
  };
}

/** The user's approval, or null when they never granted one. */
export async function readSendApproval(tx: Tx, userId: string): Promise<SendApprovalStored | null> {
  const [row] = await tx.select().from(sendApprovals).where(eq(sendApprovals.userId, userId));
  return row === undefined ? null : assemble(tx, row);
}

/**
 * Reads the approval and holds `FOR UPDATE` on its row until the transaction ends. The send check and
 * the `submit_intent` write run under it, and so do withdraw and narrow (conditions 1, 2 and 7).
 */
export async function lockSendApproval(tx: Tx, userId: string): Promise<SendApprovalStored | null> {
  const [row] = await tx
    .select()
    .from(sendApprovals)
    .where(eq(sendApprovals.userId, userId))
    .for('update');
  return row === undefined ? null : assemble(tx, row);
}

async function replaceProfiles(
  tx: Tx,
  userId: string,
  profileIds: readonly string[],
): Promise<void> {
  await tx.delete(sendApprovalProfiles).where(eq(sendApprovalProfiles.userId, userId));
  if (profileIds.length === 0) return;
  await tx
    .insert(sendApprovalProfiles)
    .values(profileIds.map((profileId) => ({ userId, profileId })));
}

export interface GrantInput {
  readonly approvalId: string;
  readonly textVersion: number;
  readonly scope: SendScope;
  readonly client: SendApprovalClient;
  readonly at: Date;
}

/**
 * Turns the approval on, or widens it: a new approval id, active, the new scope. The guard trigger
 * refuses reactivating a withdrawn row with the old id; the route also checks the text version
 * (condition 9), which a trigger cannot know.
 */
export async function writeGrant(tx: Tx, userId: string, g: GrantInput): Promise<void> {
  const values = {
    approvalId: g.approvalId,
    status: 'active' as const,
    textVersion: g.textVersion,
    dailyLimit: g.scope.dailyLimit,
    minFit: g.scope.minFit,
    excludedCompanyIds: [...g.scope.excludedCompanyIds],
    answerGroups: [...g.scope.answerGroups],
    changedAt: g.at,
    withdrawnAt: null,
    grantedClient: g.client,
  };
  await tx
    .insert(sendApprovals)
    .values({ userId, ...values, grantedAt: g.at })
    .onConflictDoUpdate({ target: sendApprovals.userId, set: { ...values, grantedAt: g.at } });
  await replaceProfiles(tx, userId, g.scope.profileIds);
}

/** Narrows an active approval: same approval id, same text version, the new (smaller) scope. */
export async function writeNarrow(
  tx: Tx,
  userId: string,
  scope: SendScope,
  at: Date,
): Promise<boolean> {
  const rows = await tx
    .update(sendApprovals)
    .set({
      dailyLimit: scope.dailyLimit,
      minFit: scope.minFit,
      excludedCompanyIds: [...scope.excludedCompanyIds],
      answerGroups: [...scope.answerGroups],
      changedAt: at,
    })
    .where(and(eq(sendApprovals.userId, userId), eq(sendApprovals.status, 'active')))
    .returning({ id: sendApprovals.userId });
  if (rows.length !== 1) return false;
  await replaceProfiles(tx, userId, scope.profileIds);
  return true;
}

/** Withdraws. Returns false when there is no active approval to withdraw (nothing written). */
export async function writeWithdraw(tx: Tx, userId: string, at: Date): Promise<boolean> {
  const rows = await tx
    .update(sendApprovals)
    .set({ status: 'withdrawn', withdrawnAt: at, changedAt: at })
    .where(and(eq(sendApprovals.userId, userId), eq(sendApprovals.status, 'active')))
    .returning({ id: sendApprovals.userId });
  return rows.length === 1;
}

/** Which of these are the caller's own profiles (RLS shows only their rows). Used to answer 400, not 500. */
export async function ownedProfileIds(
  tx: Tx,
  userId: string,
  ids: readonly string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await tx
    .select({ id: profiles.id })
    .from(profiles)
    .where(and(eq(profiles.userId, userId), inArray(profiles.id, [...ids])));
  return new Set(rows.map((r) => r.id));
}

/** Which of these company ids exist (companies are shared, so only existence is checked; condition 10). */
export async function existingCompanyIds(tx: Tx, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await tx
    .select({ id: companies.id })
    .from(companies)
    .where(inArray(companies.id, [...ids]));
  return new Set(rows.map((r) => r.id));
}
