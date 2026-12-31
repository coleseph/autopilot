/**
 * T-969 part 3d: the candidate's side of an employer's hiring stage. One message, one application, as
 * its owner. What happened to it is in the user's audit trail.
 */
import { applyEmployerStage, type DataAccess } from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';
import type { OutboxHandler } from '../workflows/dispatcher.js';

export function employerStageHandler(
  data: Pick<DataAccess, 'withUserTx'>,
): OutboxHandler<'employer_stage.changed'> {
  return async ({ userId, payload }) => {
    const { copyId, stage } = payload;
    await data.withUserTx(userId, (tx) =>
      applyEmployerStage(tx, { userId, copyId, stage, trace: currentOrigin() }),
    );
  };
}
