/**
 * Which hiring system a job is on, in SQL (T-969 part 3). A job of an outside system has a board that
 * names it. A job an employer wrote in the app has no board; its form says `autopilot`. Anything else
 * is null: no system, so nothing is ever sent for it. Expects the aliases `cb` (company_boards) and `j`.
 */
import { sql } from 'drizzle-orm';

export const JOB_ATS_CB_J = sql`coalesce(cb.ats, (SELECT nf.ats FROM form_schemas nf
  WHERE nf.id = j.form_schema_id AND nf.ats = 'autopilot' AND j.board_id IS NULL))`;
