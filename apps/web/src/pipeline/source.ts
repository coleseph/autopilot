/**
 * Where the pipeline gets its data (T-505, T-707). The default source is the API
 * (`GET /v1/applications`, `GET /v1/applications/:id`, api-source.ts); an unreachable API shows the
 * pages' error state, never invented data. Browser tests register a fixture source
 * (instrumentation.ts).
 */
import { createApiPipelineSource } from './api-source.js';
import {
  PipelineUnavailableError,
  type PipelineSource,
  type ReadyApplication,
} from './source-types.js';

export { PipelineUnavailableError, type PipelineSource, type ReadyApplication };

const KEY = Symbol.for('autopilot.web.pipelineSource');
type Holder = { [KEY]?: PipelineSource };

export function registerPipelineSource(source: PipelineSource): void {
  (globalThis as Holder)[KEY] = source;
}

export function getPipelineSource(): PipelineSource {
  return (globalThis as Holder)[KEY] ?? createApiPipelineSource();
}
