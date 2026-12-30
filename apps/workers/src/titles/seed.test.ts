/** T-989: the job is known to the catalog and the coverage check, and the runbook covers both lists. */
import { SCHEDULED_JOBS } from '@autopilot/contracts';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SCHEDULED_FUNCTIONS } from '../workflows/job-coverage.js';

describe('titles.seed_catalog wiring', () => {
  it('T-989 AC 3: the general service runs it and the job coverage check knows it', () => {
    expect(SCHEDULED_JOBS['titles.seed_catalog'].role).toBe('general');
    expect(SCHEDULED_FUNCTIONS.runTitleSeed).toBe('titles.seed_catalog');
  });

  it('T-989 AC 4: the deploy runbook says how to load O*NET and how to check the curated list', () => {
    const runbook = readFileSync(
      new URL('../../../../docs/runbooks/deploy.md', import.meta.url),
      'utf8',
    );
    expect(runbook).toContain('titles.seed_catalog');
    expect(runbook).toContain('seed:titles --onet-dir');
    expect(runbook).toContain("select count(*) from title_catalog where source like 'overlay%'");
  });
});
