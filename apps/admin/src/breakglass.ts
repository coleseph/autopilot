/**
 * Break-glass request and approval (docs/design/T-512.md section 6). This console only asks for and
 * hands over access; it never holds AWS permissions of its own. The state of a request lives with the
 * broker (a DynamoDB table owned by the `breakglass-broker` Lambda), and the broker is the only
 * principal the `autopilot-breakglass-<env>` role trusts. The rules below are the console's copy of
 * what the broker enforces again, so a bug on one side does not open access on its own.
 *
 * Read-only: a request for a write session is not offered in this release (the database login is
 * read-only by default; see docs/runbooks/infra.md).
 */
import { z } from 'zod';

export const BREAKGLASS_ENVIRONMENTS = ['staging', 'prod'] as const;
export const MIN_DURATION_MINUTES = 15;
/** AWS caps a chained role session (a Lambda role assuming another role) at one hour; a longer incident needs a second request. */
export const MAX_DURATION_MINUTES = 60;
/** A request must be approved within this long, and approved credentials collected within this long. */
export const APPROVAL_WINDOW_MS = 15 * 60_000;

export const BreakglassRequestInput = z.object({
  incidentId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/),
  reason: z.string().trim().min(10).max(1000),
  environment: z.enum(BREAKGLASS_ENVIRONMENTS),
  durationMinutes: z.coerce.number().int().min(MIN_DURATION_MINUTES).max(MAX_DURATION_MINUTES),
});
export type BreakglassRequestInput = z.infer<typeof BreakglassRequestInput>;

export const BREAKGLASS_STATUSES = ['pending', 'approved', 'issued'] as const;
export const BreakglassRecord = z.object({
  id: z.uuid(),
  incidentId: z.string(),
  environment: z.enum(BREAKGLASS_ENVIRONMENTS),
  durationMinutes: z.number().int(),
  requesterId: z.uuid(),
  requesterEmail: z.string(),
  status: z.enum(BREAKGLASS_STATUSES),
  createdAt: z.number(),
  approverId: z.uuid().optional(),
  approvedAt: z.number().optional(),
  issuedAt: z.number().optional(),
});
export type BreakglassRecord = z.infer<typeof BreakglassRecord>;

/** Short-lived AWS credentials from the broker's AssumeRole. Shown once to the requester, never stored. */
export const BreakglassCredentials = z.object({
  accessKeyId: z.string(),
  secretAccessKey: z.string(),
  sessionToken: z.string(),
  expiresAt: z.number(),
  region: z.string(),
  bastionInstanceId: z.string().optional(),
  dbHost: z.string().optional(),
});
export type BreakglassCredentials = z.infer<typeof BreakglassCredentials>;

export type BrokerRefusal =
  | 'not_found'
  | 'self_approval'
  | 'not_pending'
  | 'expired'
  | 'not_approved'
  | 'not_requester'
  | 'already_issued';

export type BrokerResult<T> = { ok: true; value: T } | { ok: false; reason: BrokerRefusal };

/** The broker as the console sees it. Production wiring calls the Lambda; tests use a fake. */
export interface BreakglassBroker {
  /** Stores a new pending request. The console generates the id so the audit row can come first. */
  create(record: BreakglassRecord): Promise<void>;
  /** Recent requests, newest first. */
  list(): Promise<BreakglassRecord[]>;
  get(id: string): Promise<BreakglassRecord | null>;
  /** The broker repeats the self-approval and window checks; `approverId` comes from the verified session. */
  approve(id: string, approverId: string): Promise<BrokerResult<BreakglassRecord>>;
  /** Marks the request issued exactly once and returns the credentials. */
  issue(id: string, requesterId: string): Promise<BrokerResult<BreakglassCredentials>>;
}

/** Pure rules, shared by the console and the tests. The broker implements the same table. */
export function approvalRefusal(
  rec: BreakglassRecord,
  approverId: string,
  now: number,
): BrokerRefusal | null {
  if (rec.requesterId === approverId) return 'self_approval';
  if (rec.status !== 'pending') return 'not_pending';
  if (now - rec.createdAt > APPROVAL_WINDOW_MS) return 'expired';
  return null;
}

export function issueRefusal(
  rec: BreakglassRecord,
  requesterId: string,
  now: number,
): BrokerRefusal | null {
  if (rec.requesterId !== requesterId) return 'not_requester';
  if (rec.status === 'issued') return 'already_issued';
  if (rec.status !== 'approved' || rec.approvedAt === undefined) return 'not_approved';
  if (now - rec.approvedAt > APPROVAL_WINDOW_MS) return 'expired';
  return null;
}

/** The audit detail for a request. The free-text reason is kept here and nowhere else. */
export function requestAuditDetail(rec: BreakglassRecord, reason: string): string {
  return `request=${rec.id} incident=${rec.incidentId} env=${rec.environment} minutes=${String(rec.durationMinutes)} reason=${reason.replaceAll(/\s+/g, ' ')}`;
}
