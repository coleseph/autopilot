/** The stable key of one model call: route, prompt, model, effort, token cap and canonical input. */
import { hashOf } from './canonical.js';
import type { LlmRoute } from './route.js';

export function fixtureKeyFor(route: LlmRoute<unknown>, input: Record<string, unknown>): string {
  return hashOf({
    route: route.name,
    prompt: route.prompt.hash,
    model: route.model,
    effort: route.effort,
    maxTokens: route.maxTokens,
    input,
  }).slice(0, 24);
}
