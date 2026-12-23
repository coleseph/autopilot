import { describe, expect, it } from 'vitest';
import { holdsStatement } from './gen-retention-migration.ts';

const ONE_LINE = `CREATE POLICY "t_retention_select" ON "t" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND (created_at < now()));`;

describe('retention policy check (T-713 follow-up)', () => {
  it('finds a statement a later migration wrapped over several lines', () => {
    const wrapped = `CREATE POLICY "t_retention_select" ON "t" FOR SELECT
  TO autopilot_worker
  USING (
    app_current_system_scope() = 'retention_purge'
    AND (created_at < now())
  );`;
    expect(holdsStatement(wrapped, ONE_LINE)).toBe(true);
  });

  it('still finds the one-line form', () => {
    expect(holdsStatement(`-- x\n${ONE_LINE}\n`, ONE_LINE)).toBe(true);
  });

  it('does not match a different predicate or a missing statement', () => {
    expect(holdsStatement(ONE_LINE.replace('now()', 'now() - 1'), ONE_LINE)).toBe(false);
    expect(holdsStatement('SELECT 1;', ONE_LINE)).toBe(false);
  });
});
