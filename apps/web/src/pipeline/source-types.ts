import type {
  PipelineApplication,
  ReadyApplication,
  SelfSentOutcome,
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
}

export class PipelineUnavailableError extends Error {
  constructor() {
    super('pipeline source is not available');
  }
}
