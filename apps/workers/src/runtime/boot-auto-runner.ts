/**
 * T-759: the cloud runner's submit workflow in the general worker. `workflow.submit` rows (written
 * when an application enters `auto_ready`) start `auto.attempt`, which launches one Fargate task
 * per attempt through the ECS launcher.
 *
 * Composing this opens nothing. The workflow asks the T-959 switch of the application's hiring
 * system for the runner route before every launch (`isRunnerRouteOpen`), in the person's own
 * transaction, and a closed or unreadable switch launches nothing. The switch is closed for
 * everyone until an operator opens it for the pilot owner (docs/runbooks/auto-runner-gate.md).
 *
 * Without the launcher's settings (an environment where the lane is not deployed) the topic is
 * disabled by name and no row of it is claimed here.
 */
import { ECSClient } from '@aws-sdk/client-ecs';
import {
  createEcsLauncher,
  registerAutoAttempt,
  type AutoAttemptInput,
} from '../auto-runner/index.js';
import { isRunnerRouteOpen } from '../auto-runner/route.js';
import type { WorkflowDefinition } from '../workflows/define.js';
import { s3Client, WorkerCompositionError, type WorkerCtx } from './boot-context.js';
import { workerGroupEnabled } from './config.js';
import { parseRunnerSubnets } from './runner-subnets.js';

export function buildAutoAttempt(ctx: WorkerCtx): WorkflowDefinition<AutoAttemptInput> | undefined {
  const { cfg } = ctx;
  if (!workerGroupEnabled(cfg, 'autoRunner')) {
    ctx.disabled.push('workflow.submit');
    return undefined;
  }
  const subnetsByVendor = parseRunnerSubnets(cfg.AUTO_RUNNER_SUBNETS);
  // The boot config already refused this; a second check keeps the launcher's input total.
  if (subnetsByVendor === null)
    throw new WorkerCompositionError('the runner subnets are not set for every hiring system');
  const launcher = createEcsLauncher({
    ecs: ctx.clients.ecs ?? new ECSClient(ctx.region),
    s3: s3Client(ctx),
    config: {
      cluster: cfg.AUTO_RUNNER_CLUSTER as string,
      taskDefinition: cfg.AUTO_RUNNER_TASK_DEFINITION as string,
      subnetsByVendor,
      securityGroups: [cfg.AUTO_RUNNER_SECURITY_GROUP as string],
      bucket: cfg.AUTO_RUNNER_HANDOFF_BUCKET as string,
      kmsKeyId: cfg.AUTO_RUNNER_KMS_KEY_ID as string,
    },
  });
  return registerAutoAttempt({
    data: ctx.data,
    launcher,
    // The runner's gate: the T-959 switch, read fresh for every launch. Nothing else opens it.
    autoAvailable: isRunnerRouteOpen(ctx.data),
    logger: ctx.log,
  });
}
