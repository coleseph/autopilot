import {
  AppError,
  MAX_ACTIVE_SUPPORT_GRANTS,
  SUPPORT_DURATION_HOURS,
  SUPPORT_SCOPES,
  type SupportActivityItem,
  type SupportGrant,
  type SupportScope,
} from '@autopilot/contracts';
import { auditEvents, supportAccessGrants, type Tx } from '@autopilot/db';
import { and, desc, eq, gt, isNull, like, lt, or, sql } from 'drizzle-orm';
import type { UserTx } from '../deps';
import type { CreateGrantInput, SupportCtx, SupportService } from './types';

const db = (tx: UserTx): Tx => tx as Tx;
type GrantRow = typeof supportAccessGrants.$inferSelect;

const KNOWN: ReadonlySet<string> = new Set(SUPPORT_SCOPES);

function toGrant(row: GrantRow): SupportGrant {
  return {
    id: row.id,
    scopes: (row.scopes ?? []).filter((s): s is SupportScope => KNOWN.has(s)),
    ticketRef: row.ticketRef,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
  };
}

async function audit(
  tx: Tx,
  c: SupportCtx,
  action: 'support.grant.create' | 'support.grant.revoke',
  grantId: string,
  reason: string,
): Promise<void> {
  await tx.insert(auditEvents).values({
    userId: c.userId,
    actor: `user:${c.userId}`,
    action,
    targetType: 'support_grant',
    targetId: grantId,
    reason,
    traceId: c.traceId,
  });
}

const active = (userId: string, now: Date) =>
  and(
    eq(supportAccessGrants.userId, userId),
    isNull(supportAccessGrants.revokedAt),
    gt(supportAccessGrants.expiresAt, now),
  );

/** Short, stable label for a staff member; the email never leaves the database. */
export const agentLabel = (actor: string): string | null =>
  actor.startsWith('support:')
    ? `Support agent #${actor.slice('support:'.length, 'support:'.length + 8)}`
    : null;

export function createSupportService(): SupportService {
  return {
    async owns(tx, userId, grantId) {
      const rows = await db(tx)
        .select({ id: supportAccessGrants.id })
        .from(supportAccessGrants)
        .where(and(eq(supportAccessGrants.id, grantId), eq(supportAccessGrants.userId, userId)))
        .limit(1);
      return rows.length > 0;
    },

    async create(tx, c, input: CreateGrantInput, now) {
      const t = db(tx);
      // Serializes concurrent creates so the limit holds.
      await t.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`support:${c.userId}`}, 0))`,
      );
      const open = await t
        .select({ id: supportAccessGrants.id })
        .from(supportAccessGrants)
        .where(active(c.userId, now));
      if (open.length >= MAX_ACTIVE_SUPPORT_GRANTS) {
        throw new AppError(
          'conflict',
          'You already have the maximum number of active support grants',
        );
      }
      const scopes = [...new Set(input.scopes)];
      const expiresAt = new Date(
        now.getTime() + SUPPORT_DURATION_HOURS[input.duration] * 3_600_000,
      );
      const [row] = await t
        .insert(supportAccessGrants)
        .values({
          userId: c.userId,
          staffUserId: null,
          scopes,
          ticketRef: input.ticketRef ?? null,
          expiresAt,
        })
        .returning();
      if (!row) throw new AppError('internal', 'grant insert returned no row');
      await audit(t, c, 'support.grant.create', row.id, `${scopes.join(',')} ${input.duration}`);
      return toGrant(row);
    },

    async list(tx, userId, now, page) {
      const rows = await db(tx)
        .select()
        .from(supportAccessGrants)
        .where(active(userId, now))
        .orderBy(desc(supportAccessGrants.createdAt), supportAccessGrants.id)
        .limit(page.limit + 1)
        .offset(page.offset);
      return rows.map(toGrant);
    },

    async revoke(tx, c, grantId, now) {
      const t = db(tx);
      const [row] = await t
        .update(supportAccessGrants)
        .set({ revokedAt: now })
        .where(
          and(
            eq(supportAccessGrants.id, grantId),
            eq(supportAccessGrants.userId, c.userId),
            isNull(supportAccessGrants.revokedAt),
          ),
        )
        .returning();
      if (row) {
        await audit(t, c, 'support.grant.revoke', grantId, 'user_revoked');
        return toGrant(row);
      }
      // Already revoked: revoking again is a no-op that returns the grant.
      const [existing] = await t
        .select()
        .from(supportAccessGrants)
        .where(and(eq(supportAccessGrants.id, grantId), eq(supportAccessGrants.userId, c.userId)))
        .limit(1);
      if (!existing) throw new AppError('not_found', 'Grant not found');
      return toGrant(existing);
    },

    async activity(tx, userId, q) {
      const limit = q.limit ?? 50;
      const rows = await db(tx)
        .select()
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.userId, userId),
            or(
              like(auditEvents.actor, 'support:%'),
              like(auditEvents.action, 'support.%'),
              eq(auditEvents.action, 'breakglass.use'),
            ),
            q.before ? lt(auditEvents.createdAt, new Date(q.before)) : undefined,
          ),
        )
        .orderBy(desc(auditEvents.createdAt))
        .limit(limit + 1);
      const page = rows.slice(0, limit);
      const items: SupportActivityItem[] = page.map((r) => ({
        id: r.id,
        action: r.action,
        agent: agentLabel(r.actor),
        scope: r.action === 'support.data.view' ? r.reason : null,
        grantId: r.targetType === 'support_grant' ? r.targetId : null,
        at: r.createdAt.toISOString(),
      }));
      const last = page[page.length - 1];
      return {
        items,
        nextBefore: rows.length > limit && last ? last.createdAt.toISOString() : null,
      };
    },
  };
}
