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
import { currentOrigin } from './origin.js';

const AuditEventSchema = z.object({
  userId: z.uuid().nullable(),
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
 * Audit actions that happen before a web session exists (T-805 design section 4): a failed sign-in,
 * a lockout and the new-device notice (the auth sink's event names). A rejected T-802 client
 * assertion is a security log line, not an audit row, so it needs no entry. They record
 * `session_id: none`. Any other action from a web request without a session is a bug and throws.
 * Closed on purpose: adding an action here is a reviewed change, and each has a test.
 */
export const PRE_SESSION_AUDIT_ACTIONS = [
  'auth.sign_in.failure',
  'auth.lockout',
  'auth.device.new',
] as const;

export class AuditSessionMissingError extends Error {
  constructor(action: string) {
    super(`audit ${action}: a web request without a session may only write a pre-session action`);
    this.name = 'AuditSessionMissingError';
  }
}

/**
 * Resolves the trace id and session id of an audit row from the origin in scope. Throws
 * `NoActiveSpanError` with no origin and `AuditSessionMissingError` for a web request with no
 * session writing anything outside the allowlist, before any row is written.
 */
export function auditOrigin(action: string): { traceId: string; sessionId: string | null } {
  const origin = currentOrigin();
  if (origin.kind !== 'request') return { traceId: origin.traceId, sessionId: null };
  const pre = (PRE_SESSION_AUDIT_ACTIONS as readonly string[]).includes(action);
  if (pre) return { traceId: origin.traceId, sessionId: null };
  if (origin.audience === 'web' && origin.sessionId === null) {
    throw new AuditSessionMissingError(action);
  }
  return { traceId: origin.traceId, sessionId: origin.sessionId };
}

/**
 * Writes one audit row in the caller's transaction, so the action and its audit row commit
 * or roll back together. `trace_id` and `session_id` come from the origin in scope, never from the
 * caller; with no origin nothing is written.
 */
export async function writeAudit(tx: Tx, event: AuditEvent, logger?: Logger): Promise<void> {
  const parsed = AuditEventSchema.parse(event);
  const { traceId, sessionId } = auditOrigin(parsed.action);
  await tx.insert(auditEvents).values({
    userId: parsed.userId,
    actor: parsed.actor,
    action: parsed.action,
    targetType: parsed.target?.type ?? null,
    targetId: parsed.target?.id ?? null,
    reason: parsed.reason ?? null,
    traceId,
    sessionId,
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
