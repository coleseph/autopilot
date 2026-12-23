import type {
  ExperienceBank,
  ExperienceFact,
  ExperienceItem,
  experienceFactCreate,
  experienceFactUpdate,
  experienceItemCreate,
  experienceItemUpdate,
  ResumeImport,
} from '@autopilot/contracts';
import type { UserKey } from '@autopilot/crypto';
import type { z } from 'zod';
/** Opaque RLS-scoped transaction handle (deps.UserTx); kept structural to avoid an import cycle with deps.ts. */
type UserTx = object;

export type FactPatchIn = z.infer<typeof experienceFactUpdate.body>;
export type FactIn = z.infer<typeof experienceFactCreate.body>;
export type ItemIn = z.infer<typeof experienceItemCreate.body>;
export type ItemPatchIn = z.infer<typeof experienceItemUpdate.body>;

export interface KeyProvider {
  get(userId: string): Promise<UserKey>;
}

/** Opens an import's staging key (import CMK, ADR-0026 amendment). Decrypt only. */
export interface ImportKeyOpener {
  open(userId: string, importId: string, wrapped: Uint8Array): Promise<UserKey>;
}

/** The staged text around a fact's span, or `expired` once the 24-hour staging is over. */
export type FactSource =
  | { status: 'available'; importId: string; before: string; quote: string; after: string }
  | { status: 'expired'; importId: string };

/** The seam routes use; tests inject a fake, production uses createExperienceService. */
export interface ExperienceService {
  /** RLS-scoped: true only when the import exists and belongs to `userId`. */
  ownsImport(tx: UserTx, userId: string, importId: string): Promise<boolean>;
  /** Creates (or returns) the import for a clean resume file and enqueues the workflow in the same transaction. */
  createImport(tx: UserTx, userId: string, fileId: string): Promise<ResumeImport>;
  getImport(tx: UserTx, userId: string, importId: string): Promise<ResumeImport>;

  ownsFact(tx: UserTx, userId: string, factId: string): Promise<boolean>;
  ownsItem(tx: UserTx, userId: string, itemId: string): Promise<boolean>;
  bank(tx: UserTx, userId: string): Promise<ExperienceBank>;
  /** Decrypts the excerpt around a fact's span; opens its own transaction after reading the key. */
  factSource(userId: string, factId: string): Promise<FactSource>;
  updateFact(
    tx: UserTx,
    userId: string,
    factId: string,
    patch: FactPatchIn,
  ): Promise<ExperienceFact>;
  deleteFact(tx: UserTx, userId: string, factId: string): Promise<void>;
  createFact(tx: UserTx, userId: string, fact: FactIn): Promise<ExperienceFact>;
  createItem(tx: UserTx, userId: string, item: ItemIn): Promise<ExperienceItem>;
  updateItem(
    tx: UserTx,
    userId: string,
    itemId: string,
    patch: ItemPatchIn,
  ): Promise<ExperienceItem>;
  deleteItem(tx: UserTx, userId: string, itemId: string): Promise<void>;
}
