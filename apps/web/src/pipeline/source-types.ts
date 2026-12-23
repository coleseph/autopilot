import type { PipelineApplication } from './view.js';

/** One application ready to submit on the user's computer (T-732 §5): names and a date only. */
export interface ReadyApplication {
  readonly id: string;
  readonly title: string;
  readonly company: string;
  readonly approvedAt: string;
}

export interface PipelineSource {
  list(): Promise<PipelineApplication[]>;
  /** Oldest approval first, at most 50. Throws `PipelineUnavailableError` when unreachable. */
  ready(): Promise<ReadyApplication[]>;
  get(applicationId: string): Promise<PipelineApplication | null>;
}

export class PipelineUnavailableError extends Error {
  constructor() {
    super('pipeline source is not available');
  }
}
