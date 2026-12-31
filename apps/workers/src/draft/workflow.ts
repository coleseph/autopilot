/**
 * `application.draft` (T-704, docs/design/T-704.md). Started from the `workflow.draft` outbox row
 * the state machine writes when an application enters `queued`. The workflow id is that row's
 * idempotency key (`<eventId>:workflow.draft`), so each entry into `queued` is its own attempt and
 * a re-delivered row joins the run already there.
 *
 * Steps: `form_state` (T-821: waits while the job's form is still being read), `start_draft`
 * (queued -> drafting), `draft` (tailor, cover, a save guarded on `drafting`), `draft_ready`
 * (drafting -> drafted), `prepare` (the answers, while still drafted) and `place` (T-956 part 4:
 * the lane policy v2 routes the application to Auto, one click or by hand, asks the person once,
 * skips it or holds it until the next day; draft/place.ts). State changes go through
 * `core/state-machine.transition`; an application the user withdrew or moved makes a step
 * `not_applicable` and the run ends there with no further write.
 *
 * Step outputs are codes and counts only: the resume, the letter and the posting never reach a
 * DBOS table (AC 4). This workflow has no submit path: reaching `auto_ready` only writes
 * `workflow.submit` through the state machine (T-409 consumes it).
 */
import type { DraftItemReason } from '@autopilot/contracts';
import { latestDraftStartEventId, raiseApplicationNeedsYou, type DataAccess } from '@autopilot/db';
import { DBOS } from '@dbos-inc/dbos-sdk';
import { z } from 'zod';
import { defineWorkflow, type WorkflowDefinition } from '../workflows/define.js';
import type { OutboxHandler } from '../workflows/dispatcher.js';
import { step, transitionStep } from '../workflows/steps.js';
import { draftApplication, type DraftDeps, type DraftNeedsYouReason } from './draft.js';
import { waitForForm } from './form-wait.js';
import { prepareApplicationAnswers } from '../answers/flow.js';
import { placeDrafted, preparedOrLogged, PREPARE_RETRY, type PlaceOutcome } from './place.js';

import { currentOrigin } from '@autopilot/observability';
export const DraftWorkflowInput = z.object({
  applicationId: z.uuid(),
  userId: z.uuid(),
  /**
   * T-810: the application event that wrote this run's outbox row. A run whose event is no longer
   * the latest draft start (an admin requeued an old dead row after the user retried) ends
   * `superseded` before it drafts, so one entry into queued gives one draft. Absent on runs started
   * before T-810, which skip the check.
   */
  startEventId: z.uuid().optional(),
});
export type DraftWorkflowInput = z.infer<typeof DraftWorkflowInput>;

export const DRAFT_WORKFLOW = 'application.draft';
const WORKER = 'draft';

export type DraftWorkflowResult =
  /** Placed by the lane policy: routed to a lane, asked about once, skipped, or held for a day. */
  | { readonly kind: 'placed'; readonly placement: Exclude<PlaceOutcome, { kind: 'moved' }> }
  /** The application left the path (withdrawn, skipped, moved by the user): nothing more written. */
  | { readonly kind: 'ended'; readonly at: string; readonly state: string }
  /** The draft needs the user: the application is in needs_you and this run is over. */
  | { readonly kind: 'needs_you'; readonly reason: DraftNeedsYouReason };

/** What the draft step checkpoints: a code, never text. */
type DraftStepResult =
  | { readonly kind: 'saved' }
  | { readonly kind: 'moved' }
  | { readonly kind: 'needs_you'; readonly reason: DraftNeedsYouReason };

const txContext = (userId: string, name: string) => ({
  scope: 'workflow_step' as const,
  userId,
  reason: `workflow ${DBOS.workflowID ?? ''} ${name}`.trim(),
  trace: currentOrigin(),
});

export function registerDraftWorkflow(deps: DraftDeps): WorkflowDefinition<DraftWorkflowInput> {
  return defineWorkflow(
    DRAFT_WORKFLOW,
    DraftWorkflowInput,
    async ({ applicationId, userId, startEventId }): Promise<DraftWorkflowResult> => {
      const ids = { applicationId, userId, worker: WORKER };

      if (startEventId !== undefined) {
        const current = await step('current_run', () =>
          deps.data.withSystemTx(txContext(userId, 'current_run'), async (tx) => {
            return (await latestDraftStartEventId(tx, applicationId)) === startEventId;
          }),
        );
        if (!current) return { kind: 'ended', at: 'current_run', state: 'superseded' };
      }

      // T-821: the job's form may still be on its way from the crawl. Wait for it before drafting.
      const held = await formWait(deps, ids);
      if (held !== null) return held;

      // A first run starts from `queued`. A run started by the user resolving a draft needs-you
      // item (resolve_needs_you -> drafting) finds the application already drafting.
      const started = await transitionStep(deps.data, 'start_draft', {
        ...ids,
        event: 'start_draft',
      });
      if (started.kind === 'not_applicable' && started.state !== 'drafting')
        return { kind: 'ended', at: 'start_draft', state: started.state };

      const drafted = await step(
        'draft',
        async (): Promise<DraftStepResult> => {
          const out = await draftApplication(deps, { userId, applicationId, signoffName: null });
          return out.kind === 'ok' ? { kind: 'saved' } : out;
        },
        // A model refusal or budget stop is an outcome, not an exception: retries cover I/O only.
        { retry: { maxAttempts: 3 } },
      );
      if (drafted.kind === 'moved') return { kind: 'ended', at: 'draft', state: 'moved' };
      if (drafted.kind === 'needs_you') return raiseNeedsYou(deps.data, ids, drafted.reason);

      const ready = await transitionStep(deps.data, 'draft_ready', {
        ...ids,
        event: 'draft_ready',
      });
      if (ready.kind === 'not_applicable')
        return { kind: 'ended', at: 'draft_ready', state: ready.state };

      const placement = await prepareAndPlace(deps, { userId, applicationId });
      if (placement.kind === 'moved') return { kind: 'ended', at: 'place', state: 'moved' };
      return { kind: 'placed', placement };
    },
  );
}

/**
 * T-956 part 4: the answers are prepared before the placement, which reads what is still open for
 * the person. A preparation that could not run (no usable form) is placed as such, and one that
 * fails for good is contained: the application is still placed, into the person's review (W2 on
 * #905).
 */
async function prepareAndPlace(
  deps: DraftDeps,
  ids: { readonly userId: string; readonly applicationId: string },
): Promise<PlaceOutcome> {
  const prepared = await preparedOrLogged(ids, () =>
    step(
      'prepare',
      async () => {
        const out = await prepareApplicationAnswers(deps, { ...ids, trace: currentOrigin() });
        return out.status === 'prepared' ? out : { status: out.status, reason: out.reason };
      },
      PREPARE_RETRY,
    ),
  );
  return step('place', () =>
    placeDrafted(deps, { ...ids, trace: currentOrigin(), unprepared: !prepared.ok }),
  );
}

/** A sleep that survives a restart of the worker; only valid inside a workflow. */
export const durableSleep = (ms: number): Promise<void> => DBOS.sleepms(ms);

/** T-821 D8: null once the job's form can be used; otherwise how the run ends without drafting. */
async function formWait(
  deps: DraftDeps,
  ids: { readonly applicationId: string; readonly userId: string; readonly worker: string },
): Promise<DraftWorkflowResult | null> {
  const form = await waitForForm(
    {
      data: deps.data,
      sleep: deps.formWaitSleep ?? durableSleep,
      onHeld: deps.onFormHeld ?? (() => undefined),
    },
    ids,
  );
  if (form === 'gone') return { kind: 'ended', at: 'form_wait', state: 'posting_gone' };
  if (form === 'timed_out') return raiseNeedsYou(deps.data, ids, 'form_being_read');
  return null;
}

/**
 * The draft needs the user (no citable facts, a refusal, the budget): move the application to
 * needs_you with reason `draft_failed` and, in the same transaction, raise an item naming the
 * specific code. No workflow waits
 * on it, so the user's resolution applies `resolve_needs_you` itself (T-410), back to `drafting`,
 * and the state machine starts a new run. Nothing was saved, so no partial draft exists.
 */
async function raiseNeedsYou(
  data: DataAccess,
  ids: { readonly applicationId: string; readonly userId: string; readonly worker: string },
  // Typed as the contracts' closed set: a new draft reason fails the build until it is added there.
  reason: DraftNeedsYouReason & DraftItemReason,
): Promise<DraftWorkflowResult> {
  // The item commits with the state, so the user never sees needs_you without it.
  const raised = await transitionStep(data, 'raise_needs_you', {
    ...ids,
    event: 'raise_needs_you',
    reason: 'draft_failed',
    withTransition: (tx) =>
      raiseApplicationNeedsYou(tx, {
        userId: ids.userId,
        applicationId: ids.applicationId,
        reason,
        workflowId: null,
      }),
  });
  if (raised.kind === 'not_applicable')
    return { kind: 'ended', at: 'raise_needs_you', state: raised.state };
  return { kind: 'needs_you', reason };
}

/**
 * The application event behind a `workflow.draft` row: its idempotency key is
 * `<eventId>:workflow.draft` (packages/db applyTransition). Null for any other shape.
 */
export function draftStartEventId(idempotencyKey: string): string | null {
  const m = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):workflow\.draft$/.exec(
    idempotencyKey,
  );
  return m?.[1] ?? null;
}

/** Outbox handler for `workflow.draft`. */
export const draftWorkflowHandler =
  (workflow: WorkflowDefinition<DraftWorkflowInput>): OutboxHandler<'workflow.draft'> =>
  async (message) => {
    const startEventId = draftStartEventId(message.idempotencyKey);
    await workflow.start(
      {
        applicationId: message.payload.applicationId,
        userId: message.payload.userId,
        ...(startEventId === null ? {} : { startEventId }),
      },
      { workflowId: message.idempotencyKey },
    );
  };
