/**
 * Tests only: the rules step and the model pass one after the other, as the scheduler runs them
 * (T-824). Tests about the model path then start from a freshly stored job.
 */
import { runEnrichPass, type EnrichDeps, type EnrichOptions, type EnrichSummary } from './pass.js';
import { runRulesPass } from './rules.js';

export async function readThenEnrich(
  deps: EnrichDeps,
  options: EnrichOptions = {},
): Promise<EnrichSummary> {
  await runRulesPass(deps.data, { enrichAll: options.enrichAll === true });
  return runEnrichPass(deps, options);
}
