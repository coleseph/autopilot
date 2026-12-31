/**
 * `in_app.deliver` (T-969 part 3): one automatic application to an employer inside the app. Started from
 * the `workflow.deliver_in_app` outbox row; ids only. It runs in the privacy service, the only worker
 * that may open a person's data key (ADR-0026), and never fetches anything from the open web.
 *
 * The send is one step. Nothing of it is kept before its transaction commits, so a step that fails is
 * run again from the start; when the retries are used up the application goes to the person's review
 * and is never left waiting. Step outputs are codes and ids, never an answer.
 */
import { holdInAppSend, sendInApp, type InAppSendDeps } from '@autopilot/sending';
import { z } from 'zod';
import { defineWorkflow, type WorkflowDefinition } from '../workflows/define.js';
import { startsWorkflow } from '../workflows/dispatcher.js';
import { step, type StepOptions } from '../workflows/steps.js';

export const InAppDeliveryInput = z.object({ userId: z.uuid(), applicationId: z.uuid() });
export type InAppDeliveryInput = z.infer<typeof InAppDeliveryInput>;

export type InAppDeliveryDeps = InAppSendDeps & {
  /** Told of a send whose retries ran out, before the application goes to review. */
  readonly onGaveUp?: (applicationId: string, error: unknown) => void;
  readonly retry?: StepOptions['retry'];
};

export function registerInAppDelivery(
  deps: InAppDeliveryDeps,
): WorkflowDefinition<InAppDeliveryInput> {
  return defineWorkflow('in_app.deliver', InAppDeliveryInput, async (input) => {
    try {
      return await step(
        'deliver',
        () => sendInApp(deps, input),
        deps.retry === undefined ? {} : { retry: deps.retry },
      );
    } catch (err) {
      deps.onGaveUp?.(input.applicationId, err);
      return step('hold', () => holdInAppSend(deps, input, 'retries_exhausted'));
    }
  });
}

/** Outbox handler for `workflow.deliver_in_app`: the outbox idempotency key is the workflow id. */
export const inAppDeliveryHandler = (workflow: WorkflowDefinition<InAppDeliveryInput>) =>
  startsWorkflow('workflow.deliver_in_app', workflow, (p) => ({
    userId: p.userId,
    applicationId: p.applicationId,
  }));
