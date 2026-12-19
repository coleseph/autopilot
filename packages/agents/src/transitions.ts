/**
 * agent_actions lifecycle. The database enforces the same table with a trigger (migration
 * 0008), so no code path, including a direct UPDATE, can move an action to executed without an
 * approval recorded first.
 */
import type { ActionStatus } from './types.js';

export const ACTION_TRANSITIONS: Readonly<Record<ActionStatus, readonly ActionStatus[]>> = {
  pending_approval: ['approved', 'rejected', 'expired'],
  approved: ['executed', 'expired'],
  rejected: [],
  executed: [],
  expired: [],
};

export function canTransition(from: ActionStatus, to: ActionStatus): boolean {
  return ACTION_TRANSITIONS[from].includes(to);
}
