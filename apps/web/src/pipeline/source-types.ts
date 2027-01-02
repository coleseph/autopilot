import type {
  PipelineApplication,
  ReadyApplication,
  SelfSentOutcome,
  Receipt,
  WithdrawOutcome,
} from '@autopilot/app-client/applications';

export type { ReadyApplication };

export interface PipelineSource {
  list(): Promise<PipelineApplication[]>;
  /** Oldest approval first, at most 50. Throws `PipelineUnavailableError` when unreachable. */
  ready(): Promise<ReadyApplication[]>;
  get(applicationId: string): Promise<PipelineApplication | null>;
  /** T-1021: the person says they sent it themselves, or takes that back. A refusal is a value. */
  markSent(applicationId: string): Promise<SelfSentOutcome>;
  undoMarkSent(applicationId: string): Promise<SelfSentOutcome>;
  /** What the employer received in the app (T-969). Null when it cannot be shown right now. */
  receipt(applicationId: string): Promise<Receipt | null>;
  /** Null: no answer, so the application may have been taken back. */
  withdraw(applicationId: string): Promise<WithdrawOutcome | null>;
}

export class PipelineUnavailableError extends Error {
  constructor() {
    super('pipeline source is not available');
  }
}
