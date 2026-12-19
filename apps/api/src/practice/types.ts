import type { PracticeSessionView, VoiceStatus } from '@autopilot/contracts';
/** Opaque RLS-scoped transaction handle (deps.UserTx); structural to avoid an import cycle with deps.ts. */
type UserTx = object;

export interface QueueItem {
  readonly questionKey: string;
  readonly questionText: string;
  readonly reason: 'due' | 'new_pack' | 'common';
  readonly box: number | null;
}

export interface AnswerBody {
  readonly text?: string | undefined;
  readonly fileId?: string | undefined;
  readonly durationMs?: number | undefined;
}

/** The seam practice routes use (T-602); tests inject a fake. Every call runs in the user's RLS transaction. */
export interface PracticeService {
  owns(tx: UserTx, userId: string, sessionId: string): Promise<boolean>;
  create(
    tx: UserTx,
    userId: string,
    body: { questionKey: string; mode: 'voice' | 'text' },
  ): Promise<PracticeSessionView>;
  answer(
    tx: UserTx,
    userId: string,
    sessionId: string,
    body: AnswerBody,
  ): Promise<PracticeSessionView>;
  get(tx: UserTx, sessionId: string): Promise<PracticeSessionView>;
  delete(tx: UserTx, sessionId: string): Promise<void>;
  queue(tx: UserTx): Promise<QueueItem[]>;
  voiceStatus(tx: UserTx, userId: string): Promise<VoiceStatus>;
  setVoiceConsent(tx: UserTx, userId: string, granted: boolean): Promise<VoiceStatus>;
}
