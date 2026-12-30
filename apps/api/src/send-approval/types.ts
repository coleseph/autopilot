import type {
  SendApprovalClient,
  SendApprovalView,
  SendApprovalWithdrawn,
  SendScope,
} from '@autopilot/contracts';
/** Opaque RLS-scoped transaction handle (deps.UserTx); kept structural to avoid an import cycle with deps.ts. */
type UserTx = object;

/** What `/v1/auth/me` reports about the send approval (T-955 D4). */
interface SendApprovalStatus {
  readonly ask: boolean;
  readonly status: 'none' | 'active' | 'withdrawn' | 'outdated';
}

/** The seam routes use; tests inject a fake, production uses createSendApprovalService. All run in the caller's user transaction. */
/** Who an audit row names: the clients a request may claim, plus the extension, which is known only from the auth audience. */
export type SendAuditClient = SendApprovalClient | 'extension';

export interface SendApprovalService {
  view(tx: UserTx, userId: string): Promise<SendApprovalView>;
  status(tx: UserTx, userId: string): Promise<SendApprovalStatus>;
  /** Turns sending on or widens it: a new approval id. A stale text version is 409 `stale_text`. */
  grant(
    tx: UserTx,
    userId: string,
    input: { version: number; scope: SendScope; client: SendApprovalClient },
  ): Promise<SendApprovalView>;
  /** Tightens the active approval. Any widening field is 409 `needs_step_up_route`. */
  narrow(
    tx: UserTx,
    userId: string,
    scope: SendScope,
    client: SendAuditClient,
  ): Promise<SendApprovalView>;
  withdraw(tx: UserTx, userId: string, client: SendAuditClient): Promise<SendApprovalWithdrawn>;
}
