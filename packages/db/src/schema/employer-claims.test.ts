/**
 * T-967: every foreign key of the claim tables stays on the employer side of the T-965 wall, read from
 * the Drizzle schema itself. The crawled job, company and board ids carry no foreign key on purpose.
 */
import { getTableConfig } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import {
  employerClaimedJobs,
  employerLinkRequests,
  employerPermissions,
} from './employer-claims.js';

describe('T-967 claim tables in the Drizzle schema', () => {
  it('every foreign key points at an employer table', () => {
    const edges = [employerPermissions, employerClaimedJobs, employerLinkRequests].flatMap((t) => {
      const cfg = getTableConfig(t);
      return cfg.foreignKeys.map(
        (fk) => `${cfg.name} -> ${getTableConfig(fk.reference().foreignTable).name}`,
      );
    });
    expect(edges.sort()).toEqual([
      'employer_claimed_jobs -> employer_orgs',
      'employer_claimed_jobs -> employer_permissions',
      'employer_link_requests -> employer_orgs',
      'employer_link_requests -> employer_users',
      'employer_permissions -> employer_orgs',
      'employer_permissions -> employer_users',
    ]);
  });
});
