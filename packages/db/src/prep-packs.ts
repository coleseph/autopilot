/**
 * Interview prep packs and the STAR story bank (T-601 design §5.4, §7.1, §8). Reads and writes run
 * inside the user's RLS transaction (`withUserTx`, or `withSystemTx` scope `workflow_step` with the
 * user's id). Pure data access: nothing here calls a model.
 */
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { PrepStage } from '@autopilot/contracts';
import { enqueueOutbox } from './outbox.js';
import { FAMILIES } from './seed/titles/families.js';
import type { Tx } from './tx.js';

/** Sources older than this are not used for the brief (design §7.1). */
export const BRIEF_SOURCE_MAX_AGE_DAYS = 90;
export const BRIEF_OTHER_POSTINGS = 4;

export interface PrepJob {
  readonly applicationId: string;
  readonly jobId: string;
  readonly title: string;
  readonly familyKey: string | null;
  readonly descriptionText: string | null;
  readonly canonicalUrl: string | null;
  readonly seenAt: string | null;
  readonly company: {
    readonly id: string;
    readonly name: string;
    readonly domain: string | null;
    readonly industry: string | null;
    readonly sizeBand: string | null;
  } | null;
}

export interface PrepRequirementRow {
  readonly id: string;
  readonly kind: string;
  readonly text: string;
  readonly importance: number | null;
  readonly required: boolean;
  readonly years: number | null;
}

export interface OtherPosting {
  readonly jobId: string;
  readonly title: string;
  readonly descriptionText: string;
  readonly canonicalUrl: string | null;
  readonly seenAt: string;
}

const familyKeyOf = (name: string | null): string | null =>
  name === null ? null : (FAMILIES.find((f) => f.name === name)?.key ?? null);

type JobRow = {
  application_id: string;
  job_id: string;
  title: string;
  family_name: string | null;
  description_text: string | null;
  canonical_url: string | null;
  seen_at: string | null;
  company_id: string | null;
  company_name: string | null;
  domain: string | null;
  industry: string | null;
  size_band: string | null;
};

/** The application's job, its title family and company. Null when the application is not the user's. */
export async function loadPrepJob(
  tx: Tx,
  userId: string,
  applicationId: string,
): Promise<PrepJob | null> {
  const r = await tx.execute<JobRow>(sql`
    SELECT a.id AS application_id, j.id AS job_id, j.title, f.name AS family_name,
           j.description_text, j.canonical_url,
           coalesce(j.last_seen_at, j.first_seen_at)::text AS seen_at,
           c.id AS company_id, c.name AS company_name, c.domain, c.industry, c.size_band
      FROM applications a
      JOIN jobs j ON j.id = a.job_id
      LEFT JOIN title_catalog t ON t.id = j.title_id
      LEFT JOIN title_families f ON f.id = t.family_id
      LEFT JOIN companies c ON c.id = j.company_id
     WHERE a.id = ${applicationId} AND a.user_id = ${userId}`);
  const row = r.rows[0];
  if (row === undefined) return null;
  return {
    applicationId: row.application_id,
    jobId: row.job_id,
    title: row.title,
    familyKey: familyKeyOf(row.family_name),
    descriptionText: row.description_text,
    canonicalUrl: row.canonical_url,
    seenAt: row.seen_at,
    company:
      row.company_id === null || row.company_name === null
        ? null
        : {
            id: row.company_id,
            name: row.company_name,
            domain: row.domain,
            industry: row.industry,
            sizeBand: row.size_band,
          },
  };
}

export async function loadPrepRequirements(tx: Tx, jobId: string): Promise<PrepRequirementRow[]> {
  const r = await tx.execute<{
    id: string;
    kind: string;
    text: string | null;
    importance: number | null;
    required: boolean;
    years: number | null;
  }>(sql`
    SELECT id, kind, text, importance, required, years FROM job_requirements
     WHERE job_id = ${jobId} AND text IS NOT NULL AND text <> ''
     ORDER BY importance DESC NULLS LAST, id`);
  return r.rows.map((x) => ({ ...x, text: x.text ?? '' }));
}

/** Up to 4 other open postings by the company, seen in the last 90 days, newest first. */
export async function loadOtherPostings(
  tx: Tx,
  companyId: string,
  excludeJobId: string,
): Promise<OtherPosting[]> {
  const r = await tx.execute<{
    id: string;
    title: string;
    description_text: string;
    canonical_url: string | null;
    seen_at: string;
  }>(sql`
    SELECT id, title, description_text, canonical_url,
           coalesce(last_seen_at, first_seen_at)::text AS seen_at
      FROM jobs
     WHERE company_id = ${companyId} AND id <> ${excludeJobId} AND closed_at IS NULL
       AND description_text IS NOT NULL AND description_text <> ''
       AND coalesce(last_seen_at, first_seen_at) >= now() - make_interval(days => ${BRIEF_SOURCE_MAX_AGE_DAYS})
     ORDER BY coalesce(last_seen_at, first_seen_at) DESC, id
     LIMIT ${BRIEF_OTHER_POSTINGS}`);
  return r.rows.map((x) => ({
    jobId: x.id,
    title: x.title,
    descriptionText: x.description_text,
    canonicalUrl: x.canonical_url,
    seenAt: x.seen_at,
  }));
}

/** `ARRAY[...]::uuid[]` (or an empty uuid[]) as bound parameters. */
const uuidArray = (ids: readonly string[]) =>
  ids.length === 0
    ? sql`'{}'::uuid[]`
    : sql`${sql.raw('ARRAY[')}${sql.join(
        ids.map((x) => sql`${x}`),
        sql`, `,
      )}${sql.raw(']::uuid[]')}`;

/** `ARRAY[...]::text[]` (or an empty text[]) as bound parameters. */
const textArray = (xs: readonly string[]) =>
  xs.length === 0
    ? sql`'{}'::text[]`
    : sql`${sql.raw('ARRAY[')}${sql.join(
        xs.map((x) => sql`${x}`),
        sql`, `,
      )}${sql.raw(']::text[]')}`;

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
 * citable fact of that item. Returns the story ids in input order.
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
      SELECT ${userId}, ${s.itemId}, ${key}, ${s.title}, ${textArray(s.competencies)},
             ${s.situation}, ${s.task}, ${s.action}, ${s.result}, ${facts}
       WHERE EXISTS (SELECT 1 FROM experience_items i
                      WHERE i.id = ${s.itemId} AND i.user_id = ${userId})
         AND NOT EXISTS (
               SELECT unnest(${facts})
               EXCEPT
               SELECT f.id FROM experience_facts f
                WHERE f.user_id = ${userId} AND f.experience_item_id = ${s.itemId}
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
     ORDER BY created_at, id`);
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

export interface PrepPackWrite {
  readonly applicationId: string;
  readonly interviewItemId: string | null;
  readonly stage: string;
  readonly status: 'ready' | 'partial' | 'failed';
  readonly questions: unknown;
  readonly sources: unknown;
  readonly factIds: readonly string[];
  readonly briefStatus: 'ready' | 'unavailable' | 'thin' | null;
  readonly brief: unknown;
  readonly promptVersions: unknown;
  readonly packVersion: number;
}

/**
 * One pack per application: insert, or replace the previous build. Returns the pack id. Throws when
 * the application, the interview item or a fact id is not the user's own.
 */
export async function savePrepPack(tx: Tx, userId: string, p: PrepPackWrite): Promise<string> {
  const factIds = uuidArray(p.factIds);
  // FK checks ignore RLS: the application, the interview item (on that application) and every
  // fact must be this user's own. Otherwise nothing is written and this throws.
  const r = await tx.execute<{ id: string }>(sql`
    INSERT INTO prep_packs (user_id, application_id, interview_item_id, stage, status, questions,
                            sources, fact_ids, brief_status, brief, prompt_versions, pack_version)
    SELECT ${userId}, ${p.applicationId}, ${p.interviewItemId}::uuid, ${p.stage}, ${p.status},
           ${JSON.stringify(p.questions)}::jsonb, ${JSON.stringify(p.sources)}::jsonb, ${factIds},
           ${p.briefStatus}, ${JSON.stringify(p.brief)}::jsonb,
           ${JSON.stringify(p.promptVersions)}::jsonb, ${p.packVersion}
     WHERE EXISTS (SELECT 1 FROM applications a
                    WHERE a.id = ${p.applicationId} AND a.user_id = ${userId})
       AND (${p.interviewItemId}::uuid IS NULL OR EXISTS (
              SELECT 1 FROM interview_items i
               WHERE i.id = ${p.interviewItemId}::uuid AND i.user_id = ${userId}
                 AND i.application_id = ${p.applicationId}))
       AND NOT EXISTS (
             SELECT unnest(${factIds})
             EXCEPT
             SELECT f.id FROM experience_facts f WHERE f.user_id = ${userId})
    ON CONFLICT (user_id, application_id) WHERE application_id IS NOT NULL DO UPDATE
       SET interview_item_id = coalesce(excluded.interview_item_id, prep_packs.interview_item_id),
           stage = excluded.stage, status = excluded.status, questions = excluded.questions,
           sources = excluded.sources, fact_ids = excluded.fact_ids,
           brief_status = excluded.brief_status, brief = excluded.brief,
           prompt_versions = excluded.prompt_versions, pack_version = excluded.pack_version
    RETURNING id`);
  const id = r.rows[0]?.id;
  if (id === undefined)
    throw new Error("prep pack refused: the application, item or a fact is not the user's");
  return id;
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

export interface PrepPackRequest {
  readonly userId: string;
  readonly applicationId: string;
  readonly interviewItemId: string;
  readonly stage: PrepStage;
}

/**
 * Asks the general worker to build the item's prep pack (design §2). `key` names the request: the
 * first build of an item uses `auto`, a user's regeneration a fresh id, so a re-delivered outbox row
 * never builds twice. Returns whether a new request was written.
 */
export async function enqueuePrepPack(tx: Tx, req: PrepPackRequest, key: string): Promise<boolean> {
  return enqueueOutbox(tx, {
    userId: req.userId,
    topic: 'workflow.prep_pack',
    payload: {
      userId: req.userId,
      applicationId: req.applicationId,
      interviewItemId: req.interviewItemId,
      stage: req.stage,
    },
    idempotencyKey: `prep_pack:${req.interviewItemId}:${key}`,
  });
}

/**
 * Parts of the user's own name, used only in memory by the brief check to drop a claim that names
 * the user (design §7.3). Never sent to a model, stored on the pack or logged.
 */
export async function loadUserNameParts(tx: Tx, userId: string): Promise<string[]> {
  const r = await tx.execute<{ display_name: string | null; legal_name: string | null }>(sql`
    SELECT display_name, legal_name FROM users WHERE id = ${userId}`);
  const row = r.rows[0];
  if (row === undefined) return [];
  const parts = `${row.display_name ?? ''} ${row.legal_name ?? ''}`
    .split(/[^\p{L}'-]+/u)
    .filter((p) => p.length > 1);
  return [...new Set(parts)];
}

/** Audit row for a built pack (design §10): status and counts as an enum-like reason, no text. */
export async function auditPrepPack(
  tx: Tx,
  userId: string,
  packId: string,
  reason: string,
  traceId: string | null,
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO audit_events (user_id, actor, action, target_type, target_id, reason, trace_id)
    VALUES (${userId}, 'system:coach', 'prep_pack.generated', 'prep_pack', ${packId}, ${reason},
            ${traceId})`);
}
