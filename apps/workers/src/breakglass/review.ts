/**
 * Break-glass review (T-512 part 2c-2c, docs/design/T-512.md section 6 step 6). After a session ends,
 * read the database's pgaudit lines for the break-glass login in the session window and tell each user
 * whose data was named: one `breakglass.use` audit row per user and request, in the user's own log.
 *
 * What a pgaudit line can and cannot say: it holds the statement text, not the rows returned. So a user
 * is "touched" when a statement names their id. A read of a user-owned table that names no id (a bulk
 * read), any write, and any DDL cannot be attributed to people; they are reported as findings, the
 * job pages, and incident response decides who to notify (docs/runbooks). Missing logs fail the job
 * (it pages) instead of reporting "nothing happened".
 */
import { REGISTER } from '@autopilot/core';
import { recordBreakglassUse, type DataAccess } from '@autopilot/db';
import { currentTraceId } from '@autopilot/observability';
import { randomUUID } from 'node:crypto';
import { parseAuditLine, tableOf, uuidsIn } from './pgaudit.js';

export const BREAKGLASS_DB_LOGIN = 'autopilot_breakglass_login';
/** The log export must cover the session's end to within this long, or the review fails. */
export const LOG_LAG_TOLERANCE_MS = 10 * 60_000;

export interface LogWindow {
  readonly from: Date;
  readonly to: Date;
}

export interface PgauditSource {
  /** Lines in [from, to] and how far the export has caught up (the newest log time of any user). */
  fetch(window: LogWindow): Promise<{ lines: string[]; coveredUntil: Date }>;
}

export interface ReviewInput {
  readonly requestId: string;
  readonly incidentId: string;
  readonly requesterId: string;
  readonly window: LogWindow;
}

export interface ReviewFindings {
  /** Tables of user-owned data read with no user id in the statement. */
  readonly bulkReads: string[];
  /** Statements that are not reads (the login is read-only, so this is an incident). */
  readonly nonReads: number;
  /** Lines of the login that did not parse. */
  readonly unparsed: number;
}

export interface ReviewResult {
  readonly statements: number;
  readonly usersNotified: number;
  readonly findings: ReviewFindings;
  readonly needsHuman: boolean;
}

export interface ReviewDeps {
  readonly data: DataAccess;
  readonly source: PgauditSource;
  /** Pages on-call (metric or alarm); called once when a human must act. */
  readonly page: (message: string) => void;
  readonly userTables?: ReadonlySet<string>;
}

const USER_TABLES: ReadonlySet<string> = new Set(
  REGISTER.filter((t) => t.owner === 'user').map((t) => t.name),
);

export async function reviewBreakglassSession(
  deps: ReviewDeps,
  input: ReviewInput,
): Promise<ReviewResult> {
  const userTables = deps.userTables ?? USER_TABLES;
  const { lines, coveredUntil } = await deps.source.fetch(input.window);
  if (coveredUntil.getTime() < input.window.to.getTime() - LOG_LAG_TOLERANCE_MS) {
    throw new Error(
      'break-glass review: database logs have not caught up to the end of the session',
    );
  }
  const users = new Set<string>();
  const bulk = new Set<string>();
  let statements = 0;
  let nonReads = 0;
  let unparsed = 0;
  for (const line of lines) {
    if (!line.includes(`:${BREAKGLASS_DB_LOGIN}@`)) continue;
    const parsed = parseAuditLine(line);
    if (parsed === null) {
      if (line.includes('AUDIT: ')) unparsed += 1;
      continue;
    }
    if (parsed.dbUser !== BREAKGLASS_DB_LOGIN) continue;
    statements += 1;
    if (parsed.klass !== 'READ') {
      nonReads += 1;
      continue;
    }
    const ids = uuidsIn(parsed.statement);
    for (const id of ids) users.add(id);
    const table = tableOf(parsed.objectName);
    if (ids.length === 0 && userTables.has(table)) bulk.add(table);
  }
  const traceId = currentTraceId() ?? `breakglass-review:${randomUUID()}`;
  let notified = 0;
  for (const userId of users) {
    const added = await deps.data.withSystemTx(
      { scope: 'breakglass_review', reason: `break-glass review ${input.incidentId}`, traceId },
      (tx) =>
        recordBreakglassUse(tx, {
          userId,
          requesterId: input.requesterId,
          requestId: input.requestId,
          incidentId: input.incidentId,
        }),
    );
    if (added) notified += 1;
  }
  const findings: ReviewFindings = { bulkReads: [...bulk].sort(), nonReads, unparsed };
  const needsHuman = bulk.size > 0 || nonReads > 0 || unparsed > 0;
  if (needsHuman) {
    deps.page(
      `Break-glass ${input.incidentId} (request ${input.requestId}): ${String(bulk.size)} bulk read table(s), ` +
        `${String(nonReads)} non-read statement(s), ${String(unparsed)} unparsed line(s). Decide who to notify.`,
    );
  }
  return { statements, usersNotified: notified, findings, needsHuman };
}
