/** The two checks on interview_items.kind and kind_source (T-845); kept out of coach.ts for its size budget. */
import { sql, type SQL } from 'drizzle-orm';
import { check, type AnyPgColumn } from 'drizzle-orm/pg-core';

export function kindChecks(t: { kind: AnyPgColumn; kindSource: AnyPgColumn }) {
  const kinds: SQL = sql`('recruiter_screen', 'hiring_manager', 'technical', 'onsite', 'one_way_video', 'ai_interviewer', 'online_assessment', 'take_home', 'coding', 'system_design', 'case', 'panel')`;
  return [
    check('interview_items_kind_ck', sql`${t.kind} is null or ${t.kind} in ${kinds}`),
    check(
      'interview_items_kind_source_ck',
      sql`(${t.kind} is null) = (${t.kindSource} is null) and (${t.kindSource} is null or ${t.kindSource} in ('suggested', 'chosen'))`,
    ),
  ];
}
