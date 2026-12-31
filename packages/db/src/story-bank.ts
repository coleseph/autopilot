/**
 * The STAR story bank (T-601 design §5.4): per user, not per pack. Writes check in SQL that the
 * experience item and every cited fact are the user's own citable facts, because FK checks ignore
 * RLS. A story the user edited is never overwritten by a rebuild. Pure data access.
 */
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { textArray, uuidArray } from './sql-arrays.js';
import type { Tx } from './tx.js';

/** Content key of a story: the same item and fact set give the same key (design §5.4). */
export function storyKeyOf(itemId: string, factIds: readonly string[]): string {
  return createHash('sha256')
    .update(`${itemId}|${[...factIds].sort().join(',')}`)
    .digest('hex');
}

export interface StoryWrite {
  readonly itemId: string;
  readonly title: string;
  readonly competencies: readonly string[];
  readonly situation: string | null;
  readonly task: string | null;
  readonly action: string;
  readonly result: string | null;
  readonly factIds: readonly string[];
}

/**
 * Inserts stories, or refreshes an existing story with the same content key. A story the user
 * edited is never overwritten. Throws when the item is not the user's, or a cited fact is not a
 * citable fact of that item. An imported project is an item too (T-844); its story keeps no
 * `item_id`, because that column points at `experience_items`. Returns the story ids in input order.
 */
export async function upsertStories(
  tx: Tx,
  userId: string,
  stories: readonly StoryWrite[],
): Promise<string[]> {
  const ids: string[] = [];
  for (const s of stories) {
    if (s.factIds.length === 0) throw new Error('a story must cite at least one fact');
    const key = storyKeyOf(s.itemId, s.factIds);
    const facts = uuidArray(s.factIds);
    // FK checks ignore RLS: the item and every cited fact must be this user's own, the facts must
    // belong to the item and still be citable. Otherwise nothing is written and this throws.
    const r = await tx.execute<{ id: string }>(sql`
      INSERT INTO story_bank (user_id, item_id, story_key, title, competencies, situation, task,
                              action, result, fact_ids)
      SELECT ${userId}, (SELECT i.id FROM experience_items i WHERE i.id = ${s.itemId}), ${key}, ${s.title}, ${textArray(s.competencies)},
             ${s.situation}, ${s.task}, ${s.action}, ${s.result}, ${facts}
       WHERE (EXISTS (SELECT 1 FROM experience_items i
                       WHERE i.id = ${s.itemId} AND i.user_id = ${userId})
              OR EXISTS (SELECT 1 FROM projects p
                          WHERE p.id = ${s.itemId} AND p.user_id = ${userId}))
         AND NOT EXISTS (
               SELECT unnest(${facts})
               EXCEPT
               SELECT f.id FROM experience_facts f
                WHERE f.user_id = ${userId}
                  AND (f.experience_item_id = ${s.itemId}
                       OR (f.experience_item_id IS NULL
                           AND EXISTS (SELECT 1 FROM projects p
                                        WHERE p.id = ${s.itemId} AND p.user_id = ${userId}
                                          AND f.id = ANY (p.fact_ids))))
                  AND f.user_verified_at IS NOT NULL AND f.never_use = false)
      ON CONFLICT (user_id, story_key) WHERE story_key IS NOT NULL DO UPDATE
         SET title = CASE WHEN story_bank.edited_at IS NULL THEN excluded.title ELSE story_bank.title END,
             competencies = CASE WHEN story_bank.edited_at IS NULL THEN excluded.competencies ELSE story_bank.competencies END,
             situation = CASE WHEN story_bank.edited_at IS NULL THEN excluded.situation ELSE story_bank.situation END,
             task = CASE WHEN story_bank.edited_at IS NULL THEN excluded.task ELSE story_bank.task END,
             action = CASE WHEN story_bank.edited_at IS NULL THEN excluded.action ELSE story_bank.action END,
             result = CASE WHEN story_bank.edited_at IS NULL THEN excluded.result ELSE story_bank.result END
      RETURNING id`);
    const id = r.rows[0]?.id;
    if (id === undefined)
      throw new Error("story refused: the item or a cited fact is not the user's citable fact");
    ids.push(id);
  }
  return ids;
}

export interface StoryRow {
  readonly id: string;
  readonly itemId: string | null;
  readonly title: string;
  readonly competencies: string[];
  readonly situation: string | null;
  readonly task: string | null;
  readonly action: string;
  readonly result: string | null;
  readonly factIds: string[];
  readonly questionIds: string[];
  readonly editedAt: string | null;
}

/** The user's visible stories (not hidden), oldest first. */
export async function listStories(tx: Tx, userId: string): Promise<StoryRow[]> {
  const r = await tx.execute<{
    id: string;
    item_id: string | null;
    title: string;
    competencies: string[] | null;
    situation: string | null;
    task: string | null;
    action: string;
    result: string | null;
    fact_ids: string[];
    question_ids: string[] | null;
    edited_at: string | null;
  }>(sql`
    SELECT id, item_id, title, competencies, situation, task, action, result, fact_ids,
           question_ids, edited_at::text AS edited_at
      FROM story_bank
     WHERE user_id = ${userId} AND hidden_at IS NULL
     -- Stories saved in one transaction share created_at, and their ids are in no useful order.
     ORDER BY created_at, title COLLATE "C", id`);
  return r.rows.map((x) => ({
    id: x.id,
    itemId: x.item_id,
    title: x.title,
    competencies: x.competencies ?? [],
    situation: x.situation,
    task: x.task,
    action: x.action,
    result: x.result,
    factIds: x.fact_ids,
    questionIds: x.question_ids ?? [],
    editedAt: x.edited_at,
  }));
}

/** Hides every visible story that cites a fact no longer citable (unverified or never-use). */
export async function hideStoriesWithUncitableFacts(tx: Tx, userId: string): Promise<number> {
  const r = await tx.execute(sql`
    UPDATE story_bank s SET hidden_at = now()
     WHERE s.user_id = ${userId} AND s.hidden_at IS NULL
       AND EXISTS (
         SELECT 1 FROM unnest(s.fact_ids) AS fid
          WHERE NOT EXISTS (
            SELECT 1 FROM experience_facts f
             WHERE f.id = fid AND f.user_id = ${userId}
               AND f.user_verified_at IS NOT NULL AND f.never_use = false))`);
  return r.rowCount ?? 0;
}

/** Records which questions each story answers (mirror of the pack's map, design §6). */
export async function setStoryQuestions(
  tx: Tx,
  userId: string,
  questionIdsByStory: ReadonlyMap<string, readonly string[]>,
): Promise<void> {
  for (const [storyId, qids] of questionIdsByStory) {
    const arr = uuidArray(qids);
    await tx.execute(
      sql`UPDATE story_bank SET question_ids = ${arr} WHERE id = ${storyId} AND user_id = ${userId}`,
    );
  }
}

export async function storyOwned(tx: Tx, userId: string, storyId: string): Promise<boolean> {
  const r = await tx.execute(sql`
    SELECT 1 FROM story_bank WHERE id = ${storyId} AND user_id = ${userId} AND hidden_at IS NULL`);
  return r.rows.length > 0;
}

export interface StoryEdit {
  readonly title?: string;
  readonly situation?: string | null;
  readonly task?: string | null;
  readonly action?: string;
  readonly result?: string | null;
}

/**
 * The user's own words for a story: sets the given parts and `edited_at`, so a rebuild never
 * overwrites them. `fact_ids` stay the facts the story started from (design §5.4). Returns the
 * story, or null when it is not the user's visible story.
 */
export async function editStory(
  tx: Tx,
  userId: string,
  storyId: string,
  edit: StoryEdit,
): Promise<StoryRow | null> {
  const has = (k: keyof StoryEdit) => Object.prototype.hasOwnProperty.call(edit, k);
  const r = await tx.execute<{ id: string }>(sql`
    UPDATE story_bank
       SET title = CASE WHEN ${has('title')} THEN ${edit.title ?? null}::text ELSE title END,
           situation = CASE WHEN ${has('situation')} THEN ${edit.situation ?? null}::text ELSE situation END,
           task = CASE WHEN ${has('task')} THEN ${edit.task ?? null}::text ELSE task END,
           action = CASE WHEN ${has('action')} THEN ${edit.action ?? null}::text ELSE action END,
           result = CASE WHEN ${has('result')} THEN ${edit.result ?? null}::text ELSE result END,
           edited_at = now()
     WHERE id = ${storyId} AND user_id = ${userId} AND hidden_at IS NULL
     RETURNING id`);
  if (r.rows.length === 0) return null;
  return (await listStories(tx, userId)).find((s) => s.id === storyId) ?? null;
}

/** Hides a story from the bank and every pack (the user controls their bank, D-16). */
export async function hideStory(tx: Tx, userId: string, storyId: string): Promise<boolean> {
  const r = await tx.execute(sql`
    UPDATE story_bank SET hidden_at = now()
     WHERE id = ${storyId} AND user_id = ${userId} AND hidden_at IS NULL`);
  return (r.rowCount ?? 0) > 0;
}

/** Text of the user's own facts by id, for the citation chips on a story (design §9). */
export async function factTexts(
  tx: Tx,
  userId: string,
  ids: readonly string[],
): Promise<{ id: string; text: string }[]> {
  if (ids.length === 0) return [];
  const r = await tx.execute<{ id: string; text: string }>(sql`
    SELECT id, text FROM experience_facts
     WHERE user_id = ${userId} AND id = ANY(${uuidArray(ids)}) AND text IS NOT NULL`);
  return r.rows;
}
