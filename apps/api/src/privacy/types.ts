import type { DeletionStatus } from '@autopilot/contracts';

/** The seam deletion routes use; tests inject a fake, production uses createPrivacyService. */
export interface PrivacyService {
  requestDeletion(userId: string): Promise<DeletionStatus>;
  cancelDeletion(userId: string): Promise<DeletionStatus>;
  deletionStatus(userId: string): Promise<DeletionStatus>;
}
