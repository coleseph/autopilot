import type { DeletionStatus, ExportStatus } from '@autopilot/contracts';
/** Opaque RLS-scoped transaction handle (deps.UserTx); kept structural to avoid an import cycle with deps.ts. */
type UserTx = object;

/**
 * Where a deletion request came from, so that one sign-in stays and the person can still read the
 * status and cancel. A web request names its session (T-803); a phone names its pairing (T-906).
 */
export interface DeletionKeep {
  readonly sessionId?: string | null;
  readonly pairingId?: string | null;
}

/** The seam privacy routes use; tests inject a fake, production uses createPrivacyService. */
export interface PrivacyService {
  /**
   * Every other web session and paired device of the user is revoked; the one named in `keep`
   * stays (T-803, T-906).
   */
  requestDeletion(userId: string, keep?: DeletionKeep): Promise<DeletionStatus>;
  cancelDeletion(userId: string): Promise<DeletionStatus>;
  deletionStatus(userId: string): Promise<DeletionStatus>;
  requestExport(userId: string): Promise<ExportStatus>;
  exportStatus(userId: string): Promise<{ export: ExportStatus | null }>;
  /** Ownership check for `privacy.downloadExport`, under the caller's RLS transaction. */
  ownsExport(tx: UserTx, userId: string, exportId: string): Promise<boolean>;
  downloadExport(userId: string, exportId: string): Promise<{ url: string; expiresAt: string }>;
}
