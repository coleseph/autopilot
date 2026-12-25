import type { PipelineApplication, ReadyApplication } from '@autopilot/app-client/applications';

export type { ReadyApplication };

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
