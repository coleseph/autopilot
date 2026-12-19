/**
 * Ghost timer (T-107): after an application is submitted, wait N days
 * (durable sleep, survives restarts); if nothing has moved it past
 * submitted/acknowledged/assessment by then, mark it `ghosted`.
 */
import type { DataAccess } from '@autopilot/db';
import { DBOS } from '@dbos-inc/dbos-sdk';
import { z } from 'zod';
import { defineWorkflow } from './define.js';
import { transitionStep } from './steps.js';

export const GhostTimerInput = z.object({
  applicationId: z.uuid(),
  userId: z.uuid(),
  days: z.int().min(1).max(365),
});

export function registerGhostTimer(data: DataAccess, options: { msPerDay?: number } = {}) {
  const msPerDay = options.msPerDay ?? 86_400_000;
  return defineWorkflow('application.ghost_timer', GhostTimerInput, async (input) => {
    await DBOS.sleepms(input.days * msPerDay);
    return transitionStep(data, 'ghost_timeout', {
      ...input,
      event: 'ghost_timeout',
      worker: 'ghost_timer',
      reason: 'no_response_timeout',
    });
  });
}
