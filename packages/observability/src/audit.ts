/** Audit writer (T-105 design section 4). */
import {
  ACTOR_PATTERN,
  AUDIT_ACTIONS,
  AUDIT_REASONS,
  AUDIT_TARGET_TYPES,
  type AuditAction,
} from '@autopilot/contracts';
import { auditEvents, type DataAccess, type Hmac, type Tx } from '@autopilot/db';
import { z } from 'zod';
import type { Logger } from './logger.js';
import { currentTraceId } from './tracing.js';

const AuditEventSchema = z.object({
  userId: z.string().uuid().nullable(),
  actor: z.string().regex(ACTOR_PATTERN),
  action: z.enum(AUDIT_ACTIONS),
  target: z.object({ type: z.enum(AUDIT_TARGET_TYPES), id: z.string().min(1).max(128) }).optional(),
  reason: z.enum(AUDIT_REASONS).optional(),
});

export interface AuditEvent {
  /** Subject user (whose data); null only for system-actor events without a subject. */
  userId: string | null;
  actor: string;
  action: AuditAction;
  target?: { type: (typeof AUDIT_TARGET_TYPES)[number]; id: string };
  reason?: (typeof AUDIT_REASONS)[number];
  /** keyedHash(ip) from packages/crypto; never a raw IP. */
  ipHash?: Hmac;
}

/**
 * Writes one audit row in the caller's transaction, so the action and its audit row commit
 * or roll back together. `trace_id` comes from the active span, never from the caller.
 */
export async function writeAudit(tx: Tx, event: AuditEvent, logger?: Logger): Promise<void> {
  const parsed = AuditEventSchema.parse(event);
  await tx.insert(auditEvents).values({
    userId: parsed.userId,
    actor: parsed.actor,
    action: parsed.action,
    targetType: parsed.target?.type ?? null,
    targetId: parsed.target?.id ?? null,
    reason: parsed.reason ?? null,
    traceId: currentTraceId(),
    ipHash: event.ipHash ?? null,
  });
  logger?.info('audit', {
    event: parsed.action,
    ...(parsed.userId ? { userId: parsed.userId } : {}),
    outcome: parsed.reason ?? 'recorded',
  });
}

/**
 * For failures that never commit (sign-in failure, authz denied, guard hits): own short
 * transaction, run after the request transaction has rolled back.
 */
export function writeAuditDetached(
  access: DataAccess,
  event: AuditEvent & { userId: string },
  logger?: Logger,
): Promise<void> {
  return access.withUserTx(event.userId, (tx) => writeAudit(tx, event, logger));
}
