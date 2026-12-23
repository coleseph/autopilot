/**
 * Scripted model answers for the T-728 system test (D12 amendment). One responder per route the
 * core journey reaches; a route without one fails with a typed error naming it.
 */
import { parseResume } from './responders/parse-resume.js';
import { createScriptedTransport, type Responders } from './transport.js';

export { createScriptedTransport, type Responder, type Responders } from './transport.js';

export const RESPONDERS: Responders = { parseResume };

/** The transport the workers use when LLM_MODE=scripted. */
export function createSystemTestTransport() {
  return createScriptedTransport(RESPONDERS);
}
