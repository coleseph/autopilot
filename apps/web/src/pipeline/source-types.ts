import type { PipelineApplication } from './view.js';

export interface PipelineSource {
  list(): Promise<PipelineApplication[]>;
  get(applicationId: string): Promise<PipelineApplication | null>;
}

export class PipelineUnavailableError extends Error {
  constructor() {
    super('pipeline source is not available');
  }
}
