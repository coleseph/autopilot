import type { AgentActionView } from '@autopilot/contracts';
/** Opaque RLS-scoped transaction handle (deps.UserTx); structural to avoid an import cycle with deps.ts. */
type UserTx = object;

/** The caller's web session, for the per-session first-approval step-up (T-607). */
export interface AgentSession {
  readonly id: string;
  /** Last active sign-in. */
  readonly authTime: Date;
}

export type Handoff = { channel: 'mailto'; url: string } | { channel: 'copy'; text: string };

/**
 * The seam the agent action routes use (T-604 9c). Approve, reject and execute open their own
 * transaction (the contracts set `externalIo`), so they take no `tx`. Nothing here sends anything.
 */
export interface AgentsApiService {
  owns(tx: UserTx, userId: string, actionId: string): Promise<boolean>;
  list(tx: UserTx, userId: string): Promise<AgentActionView[]>;
  approve(userId: string, session: AgentSession, actionId: string): Promise<void>;
  reject(userId: string, actionId: string): Promise<void>;
  execute(userId: string, actionId: string): Promise<Handoff>;
}
