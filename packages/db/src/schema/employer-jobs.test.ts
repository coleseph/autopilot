/**
 * T-968 (with the T-965 wall, AC 4): every foreign key of the employer job tables points at an
 * employer or shared table, read from the Drizzle schema itself. The database half is in
 * employer-role.int.test.ts.
 */
import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { TABLE_OWNERS } from '../table-owners.js';
import {
  employerFormDrafts,
  employerFormVersions,
  employerJobs,
  employerSelfIdSnapshots,
  employerSelfIdTallies,
} from './employer-jobs.js';

const TABLES: PgTable[] = [
  employerJobs,
  employerFormDrafts,
  employerFormVersions,
  employerSelfIdTallies,
  employerSelfIdSnapshots,
];

describe('T-968 employer job tables in the Drizzle schema', () => {
  it('every foreign key stays on the employer side of the T-965 wall', () => {
    const edges = TABLES.flatMap((t) => {
      const cfg = getTableConfig(t);
      return cfg.foreignKeys.map(
        (fk) => `${cfg.name} -> ${getTableConfig(fk.reference().foreignTable).name}`,
      );
    });
    expect(edges.sort()).toEqual([
      'employer_form_drafts -> employer_jobs',
      'employer_form_drafts -> employer_users',
      'employer_form_versions -> employer_jobs',
      'employer_form_versions -> employer_users',
      'employer_jobs -> employer_form_versions',
      'employer_jobs -> employer_orgs',
      'employer_jobs -> employer_users',
      'employer_self_id_snapshots -> employer_jobs',
      'employer_self_id_tallies -> employer_jobs',
    ]);
    for (const e of edges)
      for (const t of e.split(' -> '))
        expect(['employer', 'shared'], e).toContain(TABLE_OWNERS[t]?.side);
  });
});
