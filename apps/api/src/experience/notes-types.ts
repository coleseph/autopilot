import type {
  ExperienceNote,
  experienceNotesAnswer,
  experienceNotesConfirm,
  experienceNotesCreate,
} from '@autopilot/contracts';
import type { z } from 'zod';

/** Opaque RLS-scoped transaction handle (deps.UserTx); structural to avoid an import cycle with deps.ts. */
type UserTx = object;

export type Create = z.infer<typeof experienceNotesCreate.body>;
export type Answer = z.infer<typeof experienceNotesAnswer.body>;
export type Confirm = z.infer<typeof experienceNotesConfirm.body>;

/** The seam the note routes use; tests may inject a fake. */
export interface NotesService {
  ownsNote(tx: UserTx, userId: string, noteId: string): Promise<boolean>;
  create(userId: string, input: Create): Promise<ExperienceNote>;
  current(userId: string): Promise<ExperienceNote | null>;
  answer(userId: string, noteId: string, input: Answer): Promise<ExperienceNote>;
  confirm(
    userId: string,
    noteId: string,
    input: Confirm,
  ): Promise<{ itemId: string; factIds: string[] }>;
  delete(tx: UserTx, userId: string, noteId: string): Promise<void>;
}
