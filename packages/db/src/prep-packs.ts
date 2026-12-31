/**
 * Interview prep packs (T-601 design §7.1, §8); the story bank is in story-bank.ts. Reads and writes run
 * inside the user's RLS transaction (`withUserTx`, or `withSystemTx` scope `workflow_step` with the
 * user's id). Pure data access: nothing here calls a model.
 */
import { sql } from 'drizzle-orm';
import type { PrepStage, TraceOrigin } from '@autopilot/contracts';
import { enqueueOutbox } from './outbox.js';
import { FAMILIES } from './seed/titles/families.js';
import { uuidArray } from './sql-arrays.js';
import { lastSeenJ } from './last-seen.js';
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
           coalesce(${lastSeenJ}, j.first_seen_at)::text AS seen_at,
           c.id AS company_id, c.name AS company_name, c.domain, c.industry, c.size_band
      FROM applications a
      JOIN jobs j ON j.id = a.job_id
      LEFT JOIN title_catalog t ON t.id = j.title_id
      LEFT JOIN title_families f ON f.id = t.family_id
      LEFT JOIN companies c ON c.id = j.company_id
      LEFT JOIN company_boards b ON b.id = j.board_id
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
    SELECT j.id, j.title, j.description_text, j.canonical_url,
           coalesce(${lastSeenJ}, j.first_seen_at)::text AS seen_at
      FROM jobs j LEFT JOIN company_boards b ON b.id = j.board_id
     WHERE j.company_id = ${companyId} AND j.id <> ${excludeJobId} AND j.closed_at IS NULL
       AND j.description_text IS NOT NULL AND j.description_text <> ''
       AND coalesce(${lastSeenJ}, j.first_seen_at) >= now() - make_interval(days => ${BRIEF_SOURCE_MAX_AGE_DAYS})
     ORDER BY coalesce(${lastSeenJ}, j.first_seen_at) DESC, j.id
     LIMIT ${BRIEF_OTHER_POSTINGS}`);
  return r.rows.map((x) => ({
    jobId: x.id,
    title: x.title,
    descriptionText: x.description_text,
    canonicalUrl: x.canonical_url,
    seenAt: x.seen_at,
  }));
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

export interface PrepPackRequest {
  readonly userId: string;
  readonly applicationId: string;
  readonly interviewItemId: string;
  readonly stage: PrepStage;
  /** Where the request came from (T-805), so the build joins its trace. */
  readonly trace: TraceOrigin;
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
    trace: req.trace,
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
  traceId: string,
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO audit_events (user_id, actor, action, target_type, target_id, reason, trace_id)
    VALUES (${userId}, 'system:coach', 'prep_pack.generated', 'prep_pack', ${packId}, ${reason},
            ${traceId})`);
}

/** The item's application id; null when the item is not the user's or has no application. */
export async function interviewItemApplication(
  tx: Tx,
  userId: string,
  itemId: string,
): Promise<{ readonly applicationId: string | null } | null> {
  const r = await tx.execute<{ application_id: string | null }>(sql`
    SELECT application_id FROM interview_items WHERE id = ${itemId} AND user_id = ${userId}`);
  const row = r.rows[0];
  return row === undefined ? null : { applicationId: row.application_id };
}

export interface PrepPackRow {
  readonly id: string;
  readonly stage: string;
  readonly status: string;
  readonly questions: unknown;
  readonly sources: unknown;
  readonly briefStatus: string | null;
  readonly brief: unknown;
  readonly updatedAt: Date;
}

/** The application's pack, or null when none was built yet. */
export async function getPrepPack(
  tx: Tx,
  userId: string,
  applicationId: string,
): Promise<PrepPackRow | null> {
  const r = await tx.execute<{
    id: string;
    stage: string;
    status: string;
    questions: unknown;
    sources: unknown;
    brief_status: string | null;
    brief: unknown;
    updated_at: string;
  }>(sql`
    SELECT id, stage, status, questions, sources, brief_status, brief, updated_at::text AS updated_at
      FROM prep_packs WHERE user_id = ${userId} AND application_id = ${applicationId}`);
  const x = r.rows[0];
  if (x === undefined) return null;
  return {
    id: x.id,
    stage: x.stage,
    status: x.status,
    questions: x.questions,
    sources: x.sources,
    briefStatus: x.brief_status,
    brief: x.brief,
    updatedAt: new Date(x.updated_at),
  };
}

/** Marks the application's pack as being rebuilt (the UI disables "Regenerate"). */
export async function markPrepPackBuilding(
  tx: Tx,
  userId: string,
  applicationId: string,
): Promise<void> {
  await tx.execute(sql`
    UPDATE prep_packs SET status = 'building'
     WHERE user_id = ${userId} AND application_id = ${applicationId}`);
}

/** Regeneration requests for an item in the last 24 hours, on the database clock (design §2). */
export async function prepRequestsToday(tx: Tx, userId: string, itemId: string): Promise<number> {
  const r = await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM audit_events
     WHERE user_id = ${userId} AND action = 'prep_pack.requested' AND target_id = ${itemId}
       AND created_at > now() - interval '1 day'`);
  return r.rows[0]?.n ?? 0;
}

/** A user's own action on interview prep (design §10): ids only, no text. */
export async function auditCoachAction(
  tx: Tx,
  userId: string,
  action: 'prep_pack.requested' | 'story.edited' | 'story.hidden',
  targetType: 'interview_item' | 'story',
  targetId: string,
  traceId: string,
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO audit_events (user_id, actor, action, target_type, target_id, reason, trace_id)
    VALUES (${userId}, ${`user:${userId}`}, ${action}, ${targetType}, ${targetId}, 'user_request',
            ${traceId})`);
}
