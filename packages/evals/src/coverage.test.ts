/**
 * AC 1 (docs/design/T-113.md section 9, tests 1 and 2): every LLM route needs an eval manifest.
 * Routes that predate the harness are listed in NO_MANIFEST_YET. The list may only shrink: a route
 * missing from both the manifests and the list fails, and so does a listed route that gained a
 * manifest, so each route's owning item removes its own line when it adds datasets.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  ROUTING_TABLE,
  classifyEmail,
  extractJobFacts,
  extractKnockouts,
  extractRequirements,
  parseResume,
  readExperienceNote,
  rerankMatches,
  tailorResume,
  type LlmRoute,
} from '@autopilot/llm-gateway';
import { describe, expect, it } from 'vitest';
import { checkMinCases, loadCases, validateAgainstRoute } from './dataset.js';
import { parseManifest } from './manifest.js';
import type { DatasetName } from './types.js';

const ROOT = fileURLToPath(new URL('../../../fixtures/evals/', import.meta.url));

export const NO_MANIFEST_YET: readonly string[] = Object.keys(ROUTING_TABLE);

describe('eval coverage', () => {
  const hasManifest = (r: string): boolean => existsSync(`${ROOT}${r}/eval.json`);

  it.each(Object.keys(ROUTING_TABLE))(
    '%s has a manifest or is on the shrinking gap list',
    (route) => {
      if (NO_MANIFEST_YET.includes(route))
        expect(
          hasManifest(route),
          `${route} now has a manifest: remove it from NO_MANIFEST_YET`,
        ).toBe(false);
      else expect(hasManifest(route)).toBe(true);
    },
  );

  it('every manifest on disk parses and names a routing-table route', () => {
    for (const route of Object.keys(ROUTING_TABLE).filter(hasManifest)) {
      const m = parseManifest(JSON.parse(readFileSync(`${ROOT}${route}/eval.json`, 'utf8')));
      expect(m.route).toBe(route);
    }
  });
});

/**
 * Draft manifests (eval.draft.json) wait for their first AWS recordings; until then they are parsed
 * and their datasets validated against the route here, so they cannot rot.
 */
const DRAFTS: Record<string, LlmRoute<unknown>> = {
  classifyEmail,
  extractJobFacts,
  extractKnockouts,
  extractRequirements,
  parseResume,
  readExperienceNote,
  rerankMatches,
  tailorResume,
};

describe('draft manifests', () => {
  it.each(Object.keys(DRAFTS))('%s: draft manifest and datasets are valid', (name) => {
    const route = DRAFTS[name] as LlmRoute<unknown>;
    const m = parseManifest(JSON.parse(readFileSync(`${ROOT}${name}/eval.draft.json`, 'utf8')));
    expect(m.route).toBe(name);
    for (const [ds, spec] of Object.entries(m.datasets) as [DatasetName, { file: string }][]) {
      const cases = loadCases(`${ROOT}${name}/${spec.file}`);
      validateAgainstRoute(route, cases);
      checkMinCases(m, ds, cases);
    }
  });
});
