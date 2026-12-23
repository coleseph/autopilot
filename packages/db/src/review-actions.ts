/**
 * Reads and writes behind the review actions (T-708, docs/design/T-708.md section 5): the draft an
 * edit replaces, the open needs-you work an approval refuses on, and the client key an action
 * stores. The API service owns the order of the checks; these are the queries. Call inside
 * withUserTx (RLS), in the same transaction as the transition they belong to.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export interface ReviewTarget {
  readonly state: string;
  readonly profileId: string | null;
  readonly userId: string;
}

/** Locks the application row for the action; null when it is not visible to the caller. */
export async function lockReviewTarget(
  tx: Tx,
  applicationId: string,
): Promise<ReviewTarget | null> {
  const res = await tx.execute<{ state: string; profile_id: string | null; user_id: string }>(
    sql`SELECT state, profile_id, user_id FROM applications WHERE id = ${applicationId} FOR UPDATE`,
  );
  const r = res.rows[0];
  return r === undefined ? null : { state: r.state, profileId: r.profile_id, userId: r.user_id };
}

export interface DraftMeta {
  readonly version: number;
  readonly lastClientKey: string | null;
  readonly hasCoverLetter: boolean;
}

/** The draft's version and the key of the edit that wrote it; null before a draft exists. */
export async function loadDraftMeta(tx: Tx, applicationId: string): Promise<DraftMeta | null> {
  const res = await tx.execute<{
    version: number;
    last_client_key: string | null;
    has_cover: boolean;
  }>(sql`
    SELECT version, last_client_key, cover_letter IS NOT NULL AS has_cover
      FROM application_drafts WHERE application_id = ${applicationId} FOR UPDATE`);
  const r = res.rows[0];
  return r === undefined
    ? null
    : { version: r.version, lastClientKey: r.last_client_key, hasCoverLetter: r.has_cover };
}

export interface DraftEdit {
  readonly applicationId: string;
  /** The edited, validated resume. */
  readonly resume: unknown;
  /** The edited, validated letter; undefined keeps the stored one. */
  readonly coverLetter?: { readonly text: string; readonly factIds: readonly string[] };
  readonly clientKey: string;
}

/** Overwrites the draft and moves its version forward. No history is kept (data minimisation). */
export async function saveDraftEdit(tx: Tx, edit: DraftEdit): Promise<number> {
  const cover = edit.coverLetter === undefined ? null : JSON.stringify(edit.coverLetter);
  const res = await tx.execute<{ version: number }>(sql`
    UPDATE application_drafts
       SET resume = ${JSON.stringify(edit.resume)}::jsonb,
           cover_letter = CASE WHEN ${cover}::jsonb IS NULL THEN cover_letter ELSE ${cover}::jsonb END,
           version = version + 1, edited_at = now(), last_client_key = ${edit.clientKey}::uuid
     WHERE application_id = ${edit.applicationId}
 RETURNING version`);
  const v = res.rows[0]?.version;
  if (v === undefined) throw new Error('draft missing after it was locked');
  await refreshCitedFactIds(tx, edit.applicationId);
  return v;
}

/**
 * T-704: the approval fingerprint covers the facts a draft cites, so an edit restores
 * `cited_fact_ids` from what the draft now says: every `factIds` entry anywhere in the stored resume
 * and letter (the letter kept or replaced). The column has no foreign key, so only the draft owner's
 * own facts are kept; an id that names another user's fact, or no fact, is dropped.
 */
export async function refreshCitedFactIds(tx: Tx, applicationId: string): Promise<void> {
  await tx.execute(sql`
    UPDATE application_drafts d
       SET cited_fact_ids = ARRAY(
             SELECT f.id FROM experience_facts f
              WHERE f.user_id = d.user_id
                AND f.id::text IN (
                      SELECT jsonb_path_query(d.resume, 'lax $.**.factIds[*]') #>> '{}'
                      UNION
                      SELECT jsonb_path_query(coalesce(d.cover_letter, 'null'::jsonb),
                                              'lax $.**.factIds[*]') #>> '{}')
              ORDER BY f.id)
     WHERE d.application_id = ${applicationId}`);
}

export interface KeyedEvent {
  readonly event: string;
  readonly actor: string;
  readonly createdAt: Date;
}

/** The event this client key is stored on, if any (the key is unique per application). */
export async function eventWithClientKey(
  tx: Tx,
  applicationId: string,
  clientKey: string,
): Promise<KeyedEvent | null> {
  const res = await tx.execute<{ event: string; actor: string; created_at: string | Date }>(sql`
    SELECT event, actor, created_at FROM application_events
     WHERE application_id = ${applicationId} AND client_key = ${clientKey}::uuid`);
  const r = res.rows[0];
  return r === undefined
    ? null
    : { event: r.event, actor: r.actor, createdAt: new Date(r.created_at) };
}

/**
 * What still needs the user before an approval: open needs-you items (by item id) and answers
 * waiting on the user (by field signature). Ids and signatures only: never a label or a value.
 */
export async function openNeedsYouRefs(tx: Tx, applicationId: string): Promise<string[]> {
  const items = await tx.execute<{ ref: string }>(sql`
    SELECT id::text AS ref FROM needs_you_items
     WHERE application_id = ${applicationId} AND resolved_at IS NULL ORDER BY created_at, id`);
  const answers = await tx.execute<{ ref: string }>(sql`
    SELECT field_signature AS ref FROM application_answers
     WHERE application_id = ${applicationId} AND status = 'needs_you'
       AND decision <> 'skip_optional' ORDER BY created_at, id`);
  return [...new Set([...items.rows, ...answers.rows].map((r) => r.ref))];
}
