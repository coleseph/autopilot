/**
 * The pipeline read side (T-707): the user's applications keyset-paginated, and one application's
 * detail. Reads only, inside the caller's user transaction (RLS), and every query also names
 * `user_id`. The keyset is (`updated_at`, `id`) newest first. `updated_at` is carried as the
 * database's own text form so its microseconds survive the round trip through the cursor; a
 * millisecond Date would skip or repeat rows that share a millisecond. Results hold titles, state
 * names, scores and classifier labels: no answer, no self-ID value and no email subject or body.
 */
import { notAutoFlagged } from './posting-auto-flag.js';
import { ApplicationStateSchema, type ApplicationState, type Lane } from '@autopilot/contracts';
import { sql, type SQL } from 'drizzle-orm';
import { APPROVAL_INPUTS } from './approval-inputs.js';
import type { Tx } from './tx.js';

export const APPLICATIONS_PAGE_SIZE = 50;

export interface ApplicationListRow {
  readonly id: string;
  readonly title: string;
  readonly company: string;
  readonly profile: string;
  readonly state: ApplicationState;
  readonly lane: Lane | null;
  readonly updatedAt: Date;
  readonly strength: number | null;
  /** Ready to submit on the user's computer (T-732 §2): see `READY`. */
  readonly ready: boolean;
  /** Sent on the person's own word (T-754 D17): lists say "sent, you told me", never "confirmed". */
  readonly sentReported: boolean;
}

export interface ApplicationPage {
  readonly items: readonly ApplicationListRow[];
  readonly nextCursor: string | null;
  readonly total: number;
}

export interface ApplicationFilter {
  readonly profileId?: string | undefined;
  readonly state?: ApplicationState | undefined;
  readonly cursor?: string | undefined;
}

export class InvalidCursorError extends Error {
  constructor() {
    super('invalid cursor');
  }
}

interface Cursor {
  readonly u: string;
  readonly i: string;
}

/** The detail lists the latest 100 events and emails (T-727: no unbounded lists). */
const DETAIL_LIST_CAP = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const STAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/;

export function encodeCursor(updatedAtText: string, id: string): string {
  return Buffer.from(JSON.stringify({ u: updatedAtText, i: id }), 'utf8').toString('base64url');
}

export function decodeCursor(raw: string): Cursor {
  try {
    const v = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Partial<Cursor>;
    if (typeof v.u === 'string' && typeof v.i === 'string' && STAMP.test(v.u) && UUID.test(v.i)) {
      return { u: v.u, i: v.i };
    }
  } catch {
    // fall through
  }
  throw new InvalidCursorError();
}

type Raw = {
  id: string;
  title: string | null;
  company: string | null;
  profile: string | null;
  state: string;
  lane: string | null;
  updated_text: string;
  updated_at: string | Date;
  score: number | null;
  ready: boolean | null;
  sent_reported: boolean | null;
};

const strengthOf = (score: number | null): number | null =>
  score === null || !Number.isFinite(score) ? null : Math.min(100, Math.max(0, Math.round(score)));

function toRow(r: Raw): ApplicationListRow {
  return {
    id: r.id,
    title: r.title ?? '',
    company: r.company ?? '',
    profile: r.profile ?? '',
    state: ApplicationStateSchema.parse(r.state),
    lane: r.lane === 'auto' || r.lane === 'one_tap' || r.lane === 'manual' ? r.lane : null,
    updatedAt: new Date(r.updated_at),
    strength: strengthOf(r.score),
    ready: r.ready === true,
    sentReported: r.sent_reported === true,
  };
}

/**
 * "Ready to submit on your computer" (T-732 §2): a One-tap application in `approved` whose
 * approval still covers every fill input (T-708's fingerprint, the same test as
 * `approvalIsCurrent`). A stale approval is not ready: the extension's fill revises it to review.
 * The CASE keeps the fingerprint's subqueries off every row that is not approved.
 */
const READY = sql`CASE WHEN a.state = 'approved' AND a.lane = 'one_tap' AND a.approval_inputs IS NOT NULL
  THEN a.approval_inputs = ${APPROVAL_INPUTS} ELSE false END`;

/**
 * T-754 D17: the latest "sent" mark on this application is the person's own word. The CASE keeps the
 * subquery off every application that no person-sends route could have marked.
 */
const SENT_REPORTED = sql`CASE WHEN a.submitted_at IS NOT NULL AND a.lane = 'manual' THEN coalesce((
    SELECT e.reason = 'user_reported' FROM application_events e
     WHERE e.application_id = a.id AND e.event = 'mark_submitted_manually'
     ORDER BY e.created_at DESC, e.id DESC LIMIT 1), false) ELSE false END`;

const COLUMNS = sql`
  a.id, j.title, c.name AS company, p.name AS profile, a.state, a.lane,
  to_char(a.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_text, a.updated_at, m.score,
  ${READY} AS ready, ${SENT_REPORTED} AS sent_reported`;
const JOINS = sql`
  FROM applications a
  LEFT JOIN jobs j ON j.id = a.job_id
  LEFT JOIN companies c ON c.id = j.company_id
  LEFT JOIN profiles p ON p.id = a.profile_id AND p.user_id = a.user_id
  LEFT JOIN matches m ON m.id = a.match_id AND m.user_id = a.user_id`;

function where(userId: string, f: ApplicationFilter, withCursor: boolean): SQL {
  const parts: SQL[] = [sql`a.user_id = ${userId}`];
  if (f.profileId !== undefined) parts.push(sql`a.profile_id = ${f.profileId}`);
  if (f.state !== undefined) parts.push(sql`a.state = ${f.state}`);
  if (withCursor && f.cursor !== undefined) {
    const c = decodeCursor(f.cursor);
    parts.push(sql`(a.updated_at, a.id) < (${c.u}::timestamptz, ${c.i}::uuid)`);
  }
  return sql.join(parts, sql` AND `);
}

export const READY_LIST_CAP = 50;

export interface ReadyRow {
  readonly applicationId: string;
  readonly title: string;
  readonly company: string;
  /** The posting's stored URL, unchecked: the API validates it against its adapters. */
  readonly postingUrl: string | null;
  readonly approvedAt: Date;
}

/**
 * The ready list (T-732 §3): the user's ready applications, oldest approval first, at most 50.
 * Titles, company names and the posting URL only: no answer, file or draft text.
 */
export async function listReadyApplications(tx: Tx, userId: string): Promise<ReadyRow[]> {
  const res = await tx.execute<{
    id: string;
    title: string | null;
    company: string | null;
    url: string | null;
    approved_at: string | Date;
  }>(sql`
    SELECT a.id, j.title, c.name AS company, j.canonical_url AS url, a.state_changed_at AS approved_at
      FROM applications a
      LEFT JOIN jobs j ON j.id = a.job_id
      LEFT JOIN companies c ON c.id = j.company_id
     WHERE a.user_id = ${userId} AND ${READY}
     ORDER BY a.state_changed_at ASC, a.id ASC
     LIMIT ${READY_LIST_CAP}`);
  return res.rows.map((r) => ({
    applicationId: r.id,
    title: r.title ?? '',
    company: r.company ?? '',
    postingUrl: r.url,
    approvedAt: new Date(r.approved_at),
  }));
}

/** True when this application is in the ready list (T-732 §6, the reminder's 2-hour check). */
export async function isReadyForComputer(tx: Tx, applicationId: string): Promise<boolean> {
  const res = await tx.execute<{ ready: boolean }>(sql`
    SELECT ${READY} AS ready FROM applications a WHERE a.id = ${applicationId}`);
  return res.rows[0]?.ready === true;
}

/** How many of the user's applications are ready (T-732 §6): the reminder carries this count only. */
export async function countReadyApplications(tx: Tx, userId: string): Promise<number> {
  const res = await tx.execute<{ n: string }>(sql`
    SELECT count(*)::text AS n FROM applications a WHERE a.user_id = ${userId} AND ${READY}`);
  return Number(res.rows[0]?.n ?? 0);
}

/** One page, newest first: one query for the rows (a page and one more) and one for the total. */
export async function listApplications(
  tx: Tx,
  userId: string,
  filter: ApplicationFilter,
): Promise<ApplicationPage> {
  const rows = await tx.execute<Raw>(sql`
    SELECT ${COLUMNS} ${JOINS}
     WHERE ${where(userId, filter, true)}
     ORDER BY a.updated_at DESC, a.id DESC
     LIMIT ${APPLICATIONS_PAGE_SIZE + 1}`);
  const total = await tx.execute<{ n: string }>(sql`
    SELECT count(*)::text AS n FROM applications a WHERE ${where(userId, filter, false)}`);
  const page = rows.rows.slice(0, APPLICATIONS_PAGE_SIZE);
  const last = page[page.length - 1];
  return {
    items: page.map(toRow),
    nextCursor:
      rows.rows.length > APPLICATIONS_PAGE_SIZE && last !== undefined
        ? encodeCursor(last.updated_text, last.id)
        : null,
    total: Number(total.rows[0]?.n ?? 0),
  };
}

export interface ApplicationDetailRow extends ApplicationListRow {
  readonly strengthParts: readonly { key: string; score: number }[];
  readonly timeline: readonly {
    at: Date;
    fromState: ApplicationState | null;
    toState: ApplicationState;
    actor: 'user' | 'agent' | 'system';
  }[];
  readonly emails: readonly { id: string; category: string | null; receivedAt: Date | null }[];
  /** CO-16: the posting is hidden by the automatic scam score, so the application cannot be filled. */
  readonly postingUnderReview: boolean;
  /** T-969: sent to an employer in the app, so there is a receipt to read. */
  readonly hasReceipt: boolean;
  /** T-1014: an address whose replies we see was chosen, but this form carries the plain one. */
  readonly repliesToInbox: boolean;
}

const COMPONENT_KEYS = [
  'requirementCoverage',
  'seniorityFit',
  'compFit',
  'locationFit',
  'recency',
  'rerank',
] as const;

export function strengthPartsOf(components: unknown): { key: string; score: number }[] {
  if (components === null || typeof components !== 'object') return [];
  const out: { key: string; score: number }[] = [];
  for (const key of COMPONENT_KEYS) {
    const v = (components as Record<string, { value?: unknown } | undefined>)[key]?.value;
    if (typeof v === 'number' && Number.isFinite(v)) {
      out.push({ key, score: Math.min(100, Math.max(0, Math.round(v * 100))) });
    }
  }
  return out;
}

const actorKind = (actor: string): 'user' | 'agent' | 'system' =>
  actor.startsWith('user:') ? 'user' : actor.startsWith('agent:') ? 'agent' : 'system';

/** Null when the application is not the user's. */
export async function getApplicationDetail(
  tx: Tx,
  userId: string,
  applicationId: string,
): Promise<ApplicationDetailRow | null> {
  const found = await tx.execute<
    Raw & { components: unknown; under_review: boolean; replies_to_inbox: boolean; has_receipt: boolean }
  >(sql`
    SELECT ${COLUMNS}, m.components, NOT (${notAutoFlagged('j')}) AS under_review,
           EXISTS (SELECT 1 FROM application_answers aa JOIN user_settings us ON us.user_id = aa.user_id
                    WHERE aa.application_id = a.id AND aa.answer_ref = 'account:email'
                      AND us.reply_address IS NOT NULL) AS replies_to_inbox,
           EXISTS (SELECT 1 FROM application_receipts r WHERE r.application_id = a.id) AS has_receipt ${JOINS}
     WHERE a.id = ${applicationId} AND a.user_id = ${userId}`);
  const row = found.rows[0];
  if (row === undefined) return null;
  const events = await tx.execute<{
    created_at: string | Date;
    from_state: string | null;
    to_state: string;
    actor: string;
  }>(sql`
    SELECT created_at, from_state, to_state, actor FROM (
      SELECT created_at, from_state, to_state, actor, id FROM application_events
       WHERE application_id = ${applicationId} AND user_id = ${userId}
       ORDER BY created_at DESC, (from_state IS NULL), id DESC
       LIMIT ${DETAIL_LIST_CAP}) latest
     ORDER BY created_at, (from_state IS NOT NULL), id`);
  const emails = await tx.execute<{
    id: string;
    category: string | null;
    received_at: string | Date | null;
  }>(sql`
    SELECT id, category, received_at FROM email_events
     WHERE linked_application_id = ${applicationId} AND user_id = ${userId}
     ORDER BY received_at DESC NULLS LAST, id
     LIMIT ${DETAIL_LIST_CAP}`);
  return {
    ...toRow(row),
    strengthParts: strengthPartsOf(row.components),
    postingUnderReview: row.under_review,
    hasReceipt: row.has_receipt,
    repliesToInbox: row.replies_to_inbox,
    timeline: events.rows.map((e) => ({
      at: new Date(e.created_at),
      fromState: e.from_state === null ? null : ApplicationStateSchema.parse(e.from_state),
      toState: ApplicationStateSchema.parse(e.to_state),
      actor: actorKind(e.actor),
    })),
    emails: emails.rows.map((e) => ({
      id: e.id,
      category: e.category,
      receivedAt: e.received_at === null ? null : new Date(e.received_at),
    })),
  };
}
