/**
 * The input fingerprint of a One-tap approval (T-708 review, condition 11.1).
 *
 * An approval covers what the extension fills from: the application's answer rows and draft, the
 * user's stored answers and self-ID, the profile's overrides and the user's resume files. A check
 * on `updated_at` alone misses a row that is deleted after the approval (files are hard-deleted),
 * so the approve transition stores a SHA-256 over every input row's id and `updated_at`, and the
 * fill-time check recomputes it. An insert, an update or a delete in any input changes the digest.
 *
 * The application's profile and the resume files its answers attach are part of the digest too, so
 * switching either after the approval invalidates it even when no input row changed.
 *
 * The fragment is correlated: the caller supplies `applications a` in its FROM clause.
 */
import { sql, type SQL } from 'drizzle-orm';

/** One input source: its label and the rows as `id@updated_at` (microseconds), sorted by id. */
function part(label: string, rows: SQL): SQL {
  return sql`${label}::text || ':' || coalesce((${rows}), '')`;
}

function rowsOf(table: SQL, alias: SQL, where: SQL): SQL {
  return sql`SELECT string_agg(${alias}.id::text || '@'
                 || (extract(epoch FROM ${alias}.updated_at) * 1000000)::bigint::text,
                 ',' ORDER BY ${alias}.id)
               FROM ${table} ${alias} WHERE ${where}`;
}

/** The fingerprint of application `a`'s fill inputs, as bytea. */
export const APPROVAL_INPUTS: SQL = sql`sha256(convert_to(concat_ws('|',
  'profile:' || coalesce(a.profile_id::text, ''),
  'resume_files:' || coalesce((SELECT string_agg(DISTINCT r.answer_ref, ',' ORDER BY r.answer_ref)
                                 FROM application_answers r
                                WHERE r.application_id = a.id AND r.answer_ref LIKE 'file:%'), ''),
  ${part('application_answers', rowsOf(sql`application_answers`, sql`x`, sql`x.application_id = a.id`))},
  ${part('application_drafts', rowsOf(sql`application_drafts`, sql`d`, sql`d.application_id = a.id`))},
  ${part('answers', rowsOf(sql`answers`, sql`s`, sql`s.user_id = a.user_id`))},
  ${part(
    'profile_answer_overrides',
    rowsOf(
      sql`profile_answer_overrides`,
      sql`o`,
      sql`o.user_id = a.user_id AND o.profile_id = a.profile_id`,
    ),
  )},
  ${part('files', rowsOf(sql`files`, sql`f`, sql`f.user_id = a.user_id AND f.purpose = 'resume'`))}
), 'UTF8'))`;
