// The break-glass broker (T-512, docs/design/T-512.md section 6). It is the only principal the
// `autopilot-breakglass-<env>` role trusts. Plain ESM with no dependencies so it runs as is on the
// Lambda runtime; the AWS clients are injected (see index.mjs), which keeps every rule testable.
//
// Trust: only the admin console's task role may invoke this function (IAM), and the console has already
// checked the staff session and a fresh hardware-key assertion. The broker still repeats the rules that
// protect production: no self-approval, the two 15-minute windows, one issue per request, and a session
// no longer than AWS allows for a chained role (one hour).

export const APPROVAL_WINDOW_MS = 15 * 60_000;
export const MAX_SESSION_MINUTES = 60;
export const MIN_SESSION_MINUTES = 15;
/**
 * DynamoDB TTL: a request that was never issued disappears a week after it was made. Once issued, the
 * item has no expiry until it is reviewed, then a week more, so an unreviewed session can never be erased.
 */
export const RETENTION_SECONDS = 7 * 24 * 3600;
/** A finished session must be reviewed within this long (the review job pages when one is overdue). */
export const REVIEW_DEADLINE_MS = 24 * 3600_000;
/** The operations of the console's function and of the review job's function; no function serves both. */
export const CONSOLE_OPS = ['create', 'list', 'get', 'approve', 'issue'];
export const REVIEW_OPS = ['due_reviews', 'mark_reviewed'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const INCIDENT = /^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/;
const EMAIL = /^[^@\s]{1,100}@[^@\s]{1,200}$/;

/** @typedef {{ ok: true, value: unknown } | { ok: false, reason: string }} Result */

const refuse = (reason) => ({ ok: false, reason });
const ok = (value) => ({ ok: true, value });

/** The fields the console may see. Nothing secret is ever stored on a request. */
function publicRecord(item) {
  const out = {
    id: item.id,
    incidentId: item.incidentId,
    environment: item.environment,
    durationMinutes: item.durationMinutes,
    requesterId: item.requesterId,
    requesterEmail: item.requesterEmail,
    status: item.status,
    createdAt: item.createdAt,
  };
  for (const k of ['approverId', 'approvedAt', 'issuedAt', 'reviewedAt'])
    if (item[k] !== undefined) out[k] = item[k];
  return out;
}

/**
 * @param {{
 *   store: {
 *     get(id: string): Promise<object | null>,
 *     create(item: object): Promise<boolean>,
 *     list(): Promise<object[]>,
 *     approve(id: string, approverId: string, now: number, notBefore: number): Promise<boolean>,
 *     markIssued(id: string, requesterId: string, now: number, notBefore: number): Promise<boolean>,
 *   },
 *   assumeRole(input: { roleArn: string, sessionName: string, sourceIdentity: string, seconds: number, tags: Record<string, string> }): Promise<{ accessKeyId: string, secretAccessKey: string, sessionToken: string, expiration: number }>,
 *   now?: () => number,
 *   log?: (line: Record<string, unknown>) => void,
 *   roleArn: string,
 *   environment: 'staging' | 'prod',
 *   region: string,
 * }} deps
 */
export function createBroker(deps) {
  const now = deps.now ?? Date.now;
  // A function serves one set of operations (CONSOLE_OPS or REVIEW_OPS), chosen by its deployment.
  const allowed = new Set(deps.ops ?? CONSOLE_OPS);

  async function create(input) {
    const r = input ?? {};
    if (
      typeof r.id !== 'string' ||
      !UUID.test(r.id) ||
      typeof r.incidentId !== 'string' ||
      !INCIDENT.test(r.incidentId) ||
      typeof r.requesterId !== 'string' ||
      !UUID.test(r.requesterId) ||
      typeof r.requesterEmail !== 'string' ||
      !EMAIL.test(r.requesterEmail) ||
      !Number.isInteger(r.durationMinutes) ||
      r.durationMinutes < MIN_SESSION_MINUTES ||
      r.durationMinutes > MAX_SESSION_MINUTES
    ) {
      return refuse('invalid');
    }
    // One broker serves one environment; a request for the other is refused, not redirected.
    if (r.environment !== deps.environment) return refuse('wrong_environment');
    const createdAt = now();
    const created = await deps.store.create({
      id: r.id,
      incidentId: r.incidentId,
      environment: r.environment,
      durationMinutes: r.durationMinutes,
      requesterId: r.requesterId,
      requesterEmail: r.requesterEmail,
      status: 'pending',
      createdAt,
      expiresAt: Math.floor(createdAt / 1000) + RETENTION_SECONDS,
    });
    return created ? ok(null) : refuse('exists');
  }

  async function list() {
    const items = await deps.store.list();
    return ok(
      items
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, 50)
        .map(publicRecord),
    );
  }

  /**
   * Issued sessions that have ended and have not been reviewed, oldest first. The review job gets
   * everything it needs to read the database log for the session's window.
   */
  async function dueReviews() {
    const t = now();
    const items = await deps.store.listUnreviewed();
    const due = items
      .filter((i) => i.status === 'issued' && typeof i.issuedAt === 'number')
      .filter((i) => i.reviewedAt === undefined)
      .map((i) => ({ item: i, endsAt: i.issuedAt + i.durationMinutes * 60_000 }))
      .filter((x) => x.endsAt <= t)
      .sort((a, b) => a.endsAt - b.endsAt)
      .slice(0, 50)
      .map(({ item, endsAt }) => ({
        id: item.id,
        incidentId: item.incidentId,
        requesterId: item.requesterId,
        windowFrom: item.issuedAt,
        windowTo: endsAt,
        overdue: t - endsAt > REVIEW_DEADLINE_MS,
      }));
    return ok(due);
  }

  /** Marks a finished session reviewed, once. The conditional write also stops a double mark. */
  async function markReviewed(id) {
    if (typeof id !== 'string' || !UUID.test(id)) return refuse('not_found');
    const item = await deps.store.get(id);
    if (item === null) return refuse('not_found');
    const t = now();
    if (item.status !== 'issued' || typeof item.issuedAt !== 'number') return refuse('not_issued');
    if (item.issuedAt + item.durationMinutes * 60_000 > t) return refuse('not_ended');
    if (item.reviewedAt !== undefined) return refuse('already_reviewed');
    const done = await deps.store.markReviewed(id, t, Math.floor(t / 1000) + RETENTION_SECONDS);
    return done ? ok(null) : refuse('already_reviewed');
  }

  async function get(id) {
    if (typeof id !== 'string' || !UUID.test(id)) return refuse('not_found');
    const item = await deps.store.get(id);
    return item === null ? refuse('not_found') : ok(publicRecord(item));
  }

  async function approve(id, approverId) {
    if (
      typeof id !== 'string' ||
      !UUID.test(id) ||
      typeof approverId !== 'string' ||
      !UUID.test(approverId)
    )
      return refuse('not_found');
    const item = await deps.store.get(id);
    if (item === null) return refuse('not_found');
    const t = now();
    if (item.requesterId === approverId) return refuse('self_approval');
    if (item.status !== 'pending') return refuse('not_pending');
    if (t - item.createdAt > APPROVAL_WINDOW_MS) return refuse('expired');
    // The table repeats the same conditions, so two racing approvals cannot both win.
    const done = await deps.store.approve(id, approverId, t, t - APPROVAL_WINDOW_MS);
    if (!done) return refuse('not_pending');
    return ok(publicRecord({ ...item, status: 'approved', approverId, approvedAt: t }));
  }

  async function issue(id, requesterId) {
    if (
      typeof id !== 'string' ||
      !UUID.test(id) ||
      typeof requesterId !== 'string' ||
      !UUID.test(requesterId)
    )
      return refuse('not_found');
    const item = await deps.store.get(id);
    if (item === null) return refuse('not_found');
    const t = now();
    if (item.requesterId !== requesterId) return refuse('not_requester');
    if (item.status === 'issued') return refuse('already_issued');
    if (item.status !== 'approved' || typeof item.approvedAt !== 'number')
      return refuse('not_approved');
    if (item.approverId === item.requesterId) return refuse('self_approval');
    if (t - item.approvedAt > APPROVAL_WINDOW_MS) return refuse('expired');
    // Mark it issued first: a crash after this point loses the session, it never hands out two.
    const claimed = await deps.store.markIssued(id, requesterId, t, t - APPROVAL_WINDOW_MS);
    if (!claimed) return refuse('already_issued');
    const seconds = Math.min(item.durationMinutes, MAX_SESSION_MINUTES) * 60;
    const creds = await deps.assumeRole({
      roleArn: deps.roleArn,
      sessionName: `bg-${item.requesterId}`,
      sourceIdentity: item.requesterId,
      seconds,
      tags: { incident: item.incidentId, requester: item.requesterId, approver: item.approverId },
    });
    return ok({
      accessKeyId: creds.accessKeyId,
      secretAccessKey: creds.secretAccessKey,
      sessionToken: creds.sessionToken,
      expiresAt: creds.expiration,
      region: deps.region,
    });
  }

  /**
   * One entry point: `{ op, ... }` in, a result out. Anything unknown is refused. Every call leaves one
   * structured log line (operation, request id, outcome; never credentials or emails), so a page on
   * the access role can be matched here even if the console's audit trail is the compromised part.
   */
  return async function handle(event) {
    const e = event ?? {};
    const result = await dispatch(e);
    const id = typeof e.id === 'string' ? e.id : e.record?.id;
    deps.log?.({
      event: 'breakglass.broker',
      op: typeof e.op === 'string' ? e.op.slice(0, 16) : 'invalid',
      requestId: typeof id === 'string' ? id.slice(0, 36) : undefined,
      outcome: result.ok ? 'ok' : result.reason,
    });
    return result;
  };

  function dispatch(e) {
    if (!allowed.has(e.op)) return Promise.resolve(refuse('invalid'));
    switch (e.op) {
      case 'create':
        return create(e.record);
      case 'list':
        return list();
      case 'get':
        return get(e.id);
      case 'approve':
        return approve(e.id, e.approverId);
      case 'issue':
        return issue(e.id, e.requesterId);
      case 'due_reviews':
        return dueReviews();
      case 'mark_reviewed':
        return markReviewed(e.id);
      default:
        return Promise.resolve(refuse('invalid'));
    }
  }
}
