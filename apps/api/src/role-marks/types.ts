import type { RoleMarkResult } from '@autopilot/contracts';
/** Opaque RLS-scoped transaction handle (deps.UserTx); kept structural to avoid an import cycle with deps.ts. */
type UserTx = object;

/** The seam routes use; tests inject a fake, production uses createRoleMarkService. */
export interface RoleMarkService {
  /** Sets or clears a mark; refuses past the limit. */
  set(
    tx: UserTx,
    userId: string,
    roleId: string,
    kind: 'saved' | 'hidden',
    on: boolean,
  ): Promise<RoleMarkResult>;
  marked(tx: UserTx, userId: string, kind: 'saved' | 'hidden'): Promise<{ roleIds: string[] }>;
}
