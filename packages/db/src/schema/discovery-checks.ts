/** Check constraints of the discovery tables, kept beside them (the schema file is at its size limit). */
import { sql } from 'drizzle-orm';
import { check, type AnyPgColumn } from 'drizzle-orm/pg-core';

/** Keys every terms_flags object must carry (T-301; full shape is TermsFlagsSchema in contracts). */
export const termsFlagsCheck = (col: AnyPgColumn) =>
  sql`jsonb_typeof(${col}) = 'object' and ${col} ?& array['v', 'source', 'access', 'automatedApply', 'attributionRequired', 'rawRetentionDays', 'reviewedAt']`;

const JS_SAFE_MAX = sql.raw('9007199254740991');
/** T-822: a pay figure is a whole number a JavaScript reader holds exactly. */
export const payRangeCheck = (t: { payMin: AnyPgColumn; payMax: AnyPgColumn }) =>
  check(
    'jobs_pay_range_ck',
    sql`(${t.payMin} is null or ${t.payMin} between 0 and ${JS_SAFE_MAX}) and (${t.payMax} is null or ${t.payMax} between 0 and ${JS_SAFE_MAX})`,
  );

export const sourceTierCheck = (tier: AnyPgColumn) =>
  check(
    'jobs_source_tier_ck',
    sql`${tier} is null or ${tier} in ('employer_posted', 'employer_claimed', 'company_site', 'job_board')`,
  );
