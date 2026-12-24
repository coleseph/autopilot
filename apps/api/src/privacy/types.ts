import type { DeletionStatus, ExportStatus } from '@autopilot/contracts';
/** Opaque RLS-scoped transaction handle (deps.UserTx); kept structural to avoid an import cycle with deps.ts. */
type UserTx = object;

/** The seam privacy routes use; tests inject a fake, production uses createPrivacyService. */
export interface PrivacyService {
  /**
   * `keepSessionId` is the web session the request came from: every other session of the user is
   * revoked, and this one stays so the person can read the status and cancel (T-803).
   */
  requestDeletion(userId: string, keepSessionId?: string | null): Promise<DeletionStatus>;
  cancelDeletion(userId: string): Promise<DeletionStatus>;
  deletionStatus(userId: string): Promise<DeletionStatus>;
  requestExport(userId: string): Promise<ExportStatus>;
  exportStatus(userId: string): Promise<{ export: ExportStatus | null }>;
  /** Ownership check for `privacy.downloadExport`, under the caller's RLS transaction. */
  ownsExport(tx: UserTx, userId: string, exportId: string): Promise<boolean>;
  downloadExport(userId: string, exportId: string): Promise<{ url: string; expiresAt: string }>;
}
