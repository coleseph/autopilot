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
 * T-704 part 2: the rendered resume's header comes from the answer bank (already a part) and the
 * account's legal name, which is part of the digest too, so a name change voids the approval.
 *
 * T-704: so are the experience facts the draft cites (`application_drafts.cited_fact_ids`), by
 * content. A cited fact edited or deleted after the approval changes the digest; a fact the draft
 * does not cite does not.
 *
 * T-408 follow-up (found by T-728): the form the extension fills is the job's stored form schema
 * (`jobs.form_schema_id`). Discovery re-points it when a posting's form changes, and the answers
 * were prepared for the old form, so a re-pointed schema voids the approval. Schema rows are
 * versioned and never edited in place, so the id is enough.
 *
 * T-1014: a form may carry the account's address with the tag of the profile. A new tag puts another
 * address on the form, so it voids the approval. Without a tag the part is NULL and left out, so an
 * approval from before stays as it was. The account's own address counts for such a form as well: the
 * tag is added to it at fill time. An address of ours is named by its row and never changes.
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

/**
 * The cited facts by content, not `updated_at`: the embedding pass rewrites a fact's vector (and so
 * its `updated_at`) without changing what it says, which must not void an approval. A deleted fact
 * drops out of the list, and an edit, a `never_use` mark or a metric change alters its hash.
 */
const citedFacts = sql`SELECT string_agg(e.id::text || '@' || md5(concat_ws(chr(31),
                 coalesce(e.text, ''), coalesce(e.metric_value::text, ''), coalesce(e.metric_unit, ''),
                 coalesce(array_to_string(e.tools, chr(30)), ''), e.never_use::text)),
                 ',' ORDER BY e.id)
               FROM experience_facts e
              WHERE e.user_id = a.user_id
                AND e.id = ANY (coalesce((SELECT d.cited_fact_ids FROM application_drafts d
                                           WHERE d.application_id = a.id), '{}'::uuid[]))`;

/** The fingerprint of application `a`'s fill inputs, as bytea. */
export const APPROVAL_INPUTS: SQL = sql`sha256(convert_to(concat_ws('|',
  'profile:' || coalesce(a.profile_id::text, ''),
  'form_schema:' || coalesce((SELECT j.form_schema_id::text FROM jobs j WHERE j.id = a.job_id), ''),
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
  ${part('files', rowsOf(sql`files`, sql`f`, sql`f.user_id = a.user_id AND f.purpose = 'resume'`))},
  'account_name:' || md5(coalesce((SELECT u.legal_name FROM users u WHERE u.id = a.user_id), '')),
  'contact_email:' || (SELECT md5(p.contact_email_override) FROM profiles p WHERE p.id = a.profile_id),
  'jobs_email:' || (SELECT md5(u.email) FROM users u
                     WHERE u.id = a.user_id
                       AND EXISTS (SELECT 1 FROM application_answers t
                                    WHERE t.application_id = a.id AND t.answer_ref LIKE 'jobs_email:%')),
  'cited:' || coalesce((SELECT array_to_string(d.cited_fact_ids, ',')
                          FROM application_drafts d WHERE d.application_id = a.id), ''),
  ${part('experience_facts', citedFacts)}
), 'UTF8'))`;
