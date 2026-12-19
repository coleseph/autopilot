/**
 * Where the pipeline gets its data (T-505). The production source is the API
 * (`GET /v1/applications`, `GET /v1/applications/:id`); until those routes ship the default source
 * reports "unavailable" and the pages show an error state, never invented data. Browser tests
 * register a fixture source (instrumentation.ts).
 */
import type { PipelineApplication } from './view.js';

export interface PipelineSource {
  list(): Promise<PipelineApplication[]>;
  get(applicationId: string): Promise<PipelineApplication | null>;
}

const KEY = Symbol.for('autopilot.web.pipelineSource');
type Holder = { [KEY]?: PipelineSource };

export function registerPipelineSource(source: PipelineSource): void {
  (globalThis as Holder)[KEY] = source;
}

export class PipelineUnavailableError extends Error {
  constructor() {
    super('pipeline source is not available');
  }
}

export function getPipelineSource(): PipelineSource {
  const source = (globalThis as Holder)[KEY];
  if (source) return source;
  const unavailable = (): Promise<never> => Promise.reject(new PipelineUnavailableError());
  return { list: unavailable, get: unavailable };
}
