import type { VoiceProfileOut } from '@autopilot/contracts';
import type { VoiceContext } from '@autopilot/core';
/** Opaque RLS-scoped transaction handle (deps.UserTx); kept structural to avoid an import cycle with deps.ts. */
type UserTx = object;

/** The seam routes use; tests inject a fake, production uses createVoiceService. */
export interface VoiceService {
  get(tx: UserTx, userId: string): Promise<VoiceProfileOut>;
  putBannedPhrases(tx: UserTx, userId: string, phrases: string[]): Promise<VoiceProfileOut>;
  putSamples(tx: UserTx, userId: string, samples: string[]): Promise<VoiceProfileOut>;
  deleteSamples(tx: UserTx, userId: string): Promise<VoiceProfileOut>;
  /** What tailoring prompts (T-401, T-403) read: style hints plus the merged banned phrase list. */
  context(tx: UserTx, userId: string): Promise<VoiceContext>;
}
