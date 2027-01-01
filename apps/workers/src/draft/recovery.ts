/**
 * T-956 part 6: an application left in `drafted` with nothing running must not sit there unseen.
 * A killed worker is recovered by the workflow engine, and a preparation that fails is contained
 * by the workflows themselves; what is left is a `place` step that fails for good and a
 * `workflow.prepare_answers` row that goes dead. Every run lists such applications of any user
 * (ids only, the definer function of migration `t956_drafted_recovery`, scope `drafted_recovery`) and, under each
 * application's own `workflow_step` scope:
 *
 * - tries 1 and 2 queue `workflow.prepare_answers` again;
 * - try 3 queues it with `unprepared`, so the application goes to the person's review through the
 *   one writer (`placeDrafted`), whatever kept the preparation from finishing;
 * - only when it is still drafted after that is the person told: needs_you (`draft_failed`) with
 *   one application item (`preparation_failed`), in one transaction. Their "done" returns it to
 *   `drafted`, which queues a preparation and starts the count again.
 *
 * The job itself never places and never decides a lane. Tries are at least
 * `DRAFTED_STUCK_MINUTES` apart, so a run that is still going is not doubled; a second run would
 * be harmless anyway, because `place` locks the application and moves it once. Every find is
 * logged (`applications.drafted_stuck`, id and outcome only), and the first one alarms.
 */
import { InvalidTransitionError } from '@autopilot/core';
import {
  ApplicationNotFoundError,
  applyTransition,
  auditEvents,
  DRAFTED_STUCK_MINUTES,
  listStuckDrafted,
  queueDraftedRecovery,
  raiseApplicationNeedsYou,
  type DataAccess,
} from '@autopilot/db';
import { createLogger, currentOrigin, type Logger } from '@autopilot/observability';
import { METRIC_EVENTS } from '@autopilot/observability/alert-rules';

const DRAFTED_RECOVERY_BATCH = 200;
const ACTOR = 'worker:drafted_recovery' as const;
const AUDIT_ACTOR = 'system:drafted_recovery';

type DraftedRecoveryOutcome = 'queued' | 'queued_unprepared' | 'raised' | 'recent' | 'moved';

type DraftedRecoverySummary = Readonly<Record<DraftedRecoveryOutcome, number>>;

let defaultLog: Pick<Logger, 'error'> | undefined;
function processLog(): Pick<Logger, 'error'> {
  defaultLog ??= createLogger({
    service: 'workers',
    env: process.env['ENV'] ?? 'dev',
    version: process.env['APP_VERSION'] ?? '0.0.0',
  });
  return defaultLog;
}

async function recoverOne(
  data: DataAccess,
  item: { readonly userId: string; readonly applicationId: string },
): Promise<DraftedRecoveryOutcome> {
  const trace = currentOrigin();
  return data.withSystemTx(
    { scope: 'workflow_step', userId: item.userId, reason: 'drafted recovery', trace },
    async (tx): Promise<DraftedRecoveryOutcome> => {
      const step = await queueDraftedRecovery(tx, {
        ...item,
        gapMinutes: DRAFTED_STUCK_MINUTES,
        trace,
      });
      if (step.kind === 'queued') return step.unprepared ? 'queued_unprepared' : 'queued';
      if (step.kind !== 'exhausted') return step.kind;
      try {
        await applyTransition(tx, {
          applicationId: item.applicationId,
          event: 'raise_needs_you',
          actor: ACTOR,
          reason: 'draft_failed',
          trace,
        });
      } catch (err) {
        if (err instanceof InvalidTransitionError || err instanceof ApplicationNotFoundError)
          return 'moved';
        throw err;
      }
      await raiseApplicationNeedsYou(tx, {
        userId: item.userId,
        applicationId: item.applicationId,
        reason: 'preparation_failed',
        workflowId: null,
      });
      await tx.insert(auditEvents).values({
        userId: item.userId,
        actor: AUDIT_ACTOR,
        action: 'application.drafted_recovery.raised',
        targetType: 'application',
        targetId: item.applicationId,
        reason: 'policy',
        traceId: trace.traceId,
      });
      return 'raised';
    },
  );
}

export async function runDraftedRecovery(deps: {
  readonly data: DataAccess;
  readonly limit?: number;
  readonly log?: Pick<Logger, 'error'>;
}): Promise<DraftedRecoverySummary> {
  const log = deps.log ?? processLog();
  const due = await deps.data.withSystemTx(
    {
      scope: 'drafted_recovery',
      reason: 'list stuck drafted applications',
      trace: currentOrigin(),
    },
    (tx) =>
      listStuckDrafted(tx, {
        ageMinutes: DRAFTED_STUCK_MINUTES,
        limit: deps.limit ?? DRAFTED_RECOVERY_BATCH,
      }),
  );
  const summary = { queued: 0, queued_unprepared: 0, raised: 0, recent: 0, moved: 0 };
  for (const item of due) {
    const outcome = await recoverOne(deps.data, item);
    summary[outcome] += 1;
    // `recent` is a try still under way and `moved` a race: neither is a new find.
    if (outcome !== 'recent' && outcome !== 'moved')
      log.error(METRIC_EVENTS.draftedStuck, { applicationId: item.applicationId, outcome });
  }
  return summary;
}
