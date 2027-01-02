import { AppError } from '@autopilot/contracts';
import { listRoleMarks, ROLE_MARK_LIMIT, setRoleMark, type Tx } from '@autopilot/db';
import { writeAudit } from '@autopilot/observability';
import type { UserTx } from '../deps';
import type { RoleMarkService } from './types';

const db = (tx: UserTx): Tx => tx as Tx;

/** Saved and hidden roles (T-962). Each change and its audit row commit in the caller's one transaction. */
export function createRoleMarkService(): RoleMarkService {
  return {
    async set(tx, userId, roleId, kind, on) {
      const r = await setRoleMark(db(tx), userId, roleId, kind, on);
      if (r.result === 'no_such_role') throw new AppError('not_found', 'No such job');
      if (r.result === 'limit') {
        throw new AppError('conflict', `At most ${String(ROLE_MARK_LIMIT)} ${kind} jobs`, [
          { path: 'body', code: 'role_mark_limit' },
        ]);
      }
      // A press that changed nothing (the same one again, or Undo with no mark) leaves no audit row.
      if (r.changed) {
        await writeAudit(db(tx), {
          userId,
          actor: `user:${userId}`,
          action: on ? 'role_mark.set' : 'role_mark.clear',
          target: { type: 'job_role', id: `${kind}:${r.roleId}` },
          reason: 'user_request',
        });
      }
      return { roleId: r.roleId, on };
    },

    async marked(tx, userId, kind) {
      return { roleIds: await listRoleMarks(db(tx), userId, kind) };
    },
  };
}
