/**
 * rerankMatches: keeps the order the retriever chose, so the system test's ranking is whatever the
 * deterministic score produced. Fit falls by 0.02 per place; the reason names the job's title.
 */
import type { RerankMatchesOutput } from '@autopilot/llm-gateway';
import { clip, str, type Input } from './util.js';

export function rerankMatches(input: Input): RerankMatchesOutput {
  const results: RerankMatchesOutput['results'] = [];
  for (const line of str(input, 'jobs').split('\n')) {
    const [ref = '', title = ''] = line.split('|').map((p) => p.trim());
    if (!/^j[0-9]{1,2}$/.test(ref) || results.length >= 20) continue;
    results.push({
      ref,
      fit: Math.max(0, Math.round((1 - results.length * 0.02) * 100) / 100),
      reason: clip(
        title === ''
          ? 'Matches the target titles and skills'
          : `${title} matches the target titles and skills`,
        200,
      ),
    });
  }
  return { results };
}
