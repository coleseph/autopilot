/**
 * T-805 AC 2 (docs/design/T-805.md section 8): one trace id finds a user action everywhere it
 * went. The journey sends a known `traceparent` with the queue-accept call and with the approve
 * call, then asks every store for rows that carry that id. Each set must be non-empty, and a
 * workflow is found by joining `dbos.workflow_status.workflow_uuid` to `outbox.idempotency_key`
 * (the dispatcher starts each workflow with the row's key as its id). The API writes no log line
 * per request (only errors), so there is no log check; its trace shows up as the rows above.
 *
 * Raw SQL stays in the journey file (semgrep autopilot.sql-raw-outside-db), behind `TraceDb`.
 */

export interface TraceDb {
  /** `application_events.event` of every row with this trace id. */
  events(traceId: string): Promise<readonly string[]>;
  /** `audit_events.action` of every row with this trace id. */
  audit(traceId: string): Promise<readonly string[]>;
  /** The outbox rows with this trace id (the generated `trace_id` column). */
  outbox(traceId: string): Promise<readonly { readonly topic: string; readonly key: string }[]>;
  /** `dbos.workflow_status.workflow_uuid` among `keys`. */
  workflows(keys: readonly string[]): Promise<readonly string[]>;
  /** Distinct workflow ids among `keys` that have at least one recorded step. */
  steps(keys: readonly string[]): Promise<readonly string[]>;
  /** The number of `llm_calls` rows with this trace id. */
  llmCalls(traceId: string): Promise<number>;
}

export interface TraceFindings {
  readonly approveEvents: readonly string[];
  readonly approveAudit: readonly string[];
  readonly approveOutbox: readonly { readonly topic: string; readonly key: string }[];
  readonly acceptOutbox: readonly { readonly topic: string; readonly key: string }[];
  readonly workflows: readonly string[];
  readonly steps: readonly string[];
  readonly llmCalls: number;
}

export interface TraceIds {
  /** The trace id sent with the queue-accept call (it starts the drafting workflow). */
  readonly accept: string;
  /** The trace id sent with the approve call. */
  readonly approve: string;
}

export async function findByTrace(db: TraceDb, ids: TraceIds): Promise<TraceFindings> {
  const [approveEvents, approveAudit, approveOutbox, acceptOutbox, llmCalls] = await Promise.all([
    db.events(ids.approve),
    db.audit(ids.approve),
    db.outbox(ids.approve),
    db.outbox(ids.accept),
    db.llmCalls(ids.accept),
  ]);
  const keys = [...approveOutbox, ...acceptOutbox].map((r) => r.key);
  const [workflows, steps] = await Promise.all([db.workflows(keys), db.steps(keys)]);
  return {
    approveEvents,
    approveAudit,
    approveOutbox,
    acceptOutbox,
    workflows,
    steps,
    llmCalls,
  };
}

/** What AC 2 requires and the query did not find, as sentences; empty when every store has it. */
export function traceGaps(found: TraceFindings): string[] {
  const gaps: string[] = [];
  if (!found.approveEvents.includes('approve'))
    gaps.push('application_events has no `approve` row with the approve trace id');
  if (!found.approveAudit.includes('application.approve'))
    gaps.push('audit_events has no `application.approve` row with the approve trace id');
  if (!found.approveOutbox.some((r) => r.topic === 'application.approved'))
    gaps.push('outbox has no `application.approved` row with the approve trace id');
  // T-956 part 4: the answers are prepared inside the draft workflow, before the application is
  // placed, so an accept leaves no `workflow.prepare_answers` row; the draft row carries the trace.
  if (!found.acceptOutbox.some((r) => r.topic === 'workflow.draft'))
    gaps.push('outbox has no `workflow.draft` row with the accept trace id');
  const draft = found.acceptOutbox.find((r) => r.topic === 'workflow.draft');
  if (draft && !found.workflows.includes(draft.key))
    gaps.push('no dbos.workflow_status row for the `workflow.draft` outbox key');
  if (draft && !found.steps.includes(draft.key))
    gaps.push('no recorded workflow step for the `workflow.draft` outbox key');
  if (found.llmCalls === 0) gaps.push('llm_calls has no row with the accept trace id');
  return gaps;
}
