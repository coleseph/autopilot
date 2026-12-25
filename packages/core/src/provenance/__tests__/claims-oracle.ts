/**
 * Shared corpus for the T-816 claim checker oracles (claims.oracle.test.ts and
 * claims-boundaries.oracle.test.ts): the facts every case cites, the base options and the line format
 * of the golden files. Lives under __tests__ so mutation testing never mutates it.
 */
import { checkClaim, type ClaimCheckOptions } from '../claims.js';
import type { CitableFact } from '../types.js';

const F = (
  id: string,
  itemId: string,
  text: string,
  extra: Partial<CitableFact> = {},
): CitableFact => ({
  id,
  itemId,
  text,
  ...extra,
});
const FACTS: CitableFact[] = [
  F('f-team', 'r1', 'Worked on a team that built the billing service in Go.'),
  F('f-metric', 'r1', 'Cut build time for the mobile team.', { metricValue: 40 }),
  F('f-tools', 'r2', 'Ran deployments for the platform.', { tools: ['Kubernetes', 'Node.js'] }),
  F('f-money', 'r2', 'Saved $2 million in cloud spend across 3 regions.'),
  F('f-acme', 'r3', 'Worked at Acme on the search team with Elasticsearch.'),
  F('f-lead', 'r3', 'Led a group of five engineers.'),
  F('f-words', 'r1', 'Designed and shipped the reporting pipeline for finance analysts.'),
  F('f-nometric', 'r1', 'Cut build time for the mobile team.'),
  F(
    'f-nouns',
    'r1',
    'Billing ledger search queue cache index kernel router parser compiler schema tensor socket vector.',
  ),
  F('f-nullmetric', 'r1', 'Cut build time for the mobile team.', { metricValue: null }),
];
const byId = new Map(FACTS.map((f) => [f.id, f]));
const BASE: ClaimCheckOptions = {
  path: 'p',
  postingTerms: ['Go', 'Kubernetes', 'GraphQL'],
  bannedPhrases: ['synergy', 'rockstar'],
};

export type Case = readonly [
  label: string,
  text: string,
  factIds: readonly string[],
  opts?: Partial<ClaimCheckOptions>,
];
/** One golden line per case: its label, then each issue as code/severity/detail, or ok. */
export function caseLines(cases: readonly Case[]): string[] {
  return cases.map(([label, text, factIds, opts]) => {
    const issues = checkClaim({ text, factIds }, byId, { ...BASE, ...opts, path: label });
    const wrongPath = issues.some((i) => i.path !== label);
    return `${label}: ${issues.map((i) => `${i.code}/${i.severity}${i.detail === undefined ? '' : `/${i.detail}`}`).join(' ') || 'ok'}${wrongPath ? ' WRONG_PATH' : ''}`;
  });
}
