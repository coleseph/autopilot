import type { ResumeImport } from '@autopilot/contracts';
/** Opaque RLS-scoped transaction handle (deps.UserTx); kept structural to avoid an import cycle with deps.ts. */
type UserTx = object;

/** The seam routes use; tests inject a fake, production uses createExperienceService. */
export interface ExperienceService {
  /** RLS-scoped: true only when the import exists and belongs to `userId`. */
  ownsImport(tx: UserTx, userId: string, importId: string): Promise<boolean>;
  /** Creates (or returns) the import for a clean resume file and enqueues the workflow in the same transaction. */
  createImport(tx: UserTx, userId: string, fileId: string): Promise<ResumeImport>;
  getImport(tx: UserTx, userId: string, importId: string): Promise<ResumeImport>;
}
