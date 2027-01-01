/**
 * Tailoring inputs (T-401). Reads, inside the user's RLS transaction, everything the tailoring
 * step may use: the user's roles, projects, education and volunteering, each with its true kind
 * (T-844), their citable facts (verified and not never-use, T-203 section 12), skills and voice
 * profile, plus the posting's title, company and validated requirements (global S0 tables). Pure
 * reads: nothing here calls a model or writes.
 */
import {
  cleanWords,
  mayLeaveForModel,
  type CitableFact,
  type EvidenceKind,
  type RequirementLike,
  type SourceRole,
  type StyleFeatures,
} from '@autopilot/core';
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export interface TailoringInputs {
  /** Jobs first, newest first; then everything else that counts as evidence. */
  readonly roles: (SourceRole & { readonly kind: EvidenceKind })[];
  readonly facts: (CitableFact & { readonly kind: EvidenceKind })[];
  readonly skills: string[];
  readonly posting: {
    readonly title: string;
    readonly company: string | null;
    readonly requirements: RequirementLike[];
  };
  readonly voice: {
    readonly styleFeatures: StyleFeatures | null;
    readonly bannedPhrases: string[];
  };
}

type RoleRow = {
  id: string;
  title: string;
  employer: string | null;
  start_date: string | null;
  end_date: string | null;
  is_current: boolean;
  kind: EvidenceKind;
  about_work_hash: string | null;
};
type FactRow = {
  id: string;
  item_id: string;
  text: string;
  metric_value: number | null;
  tools: string[] | null;
  kind: EvidenceKind;
  about_work_hash: string | null;
};
type JobRow = {
  title: string;
  company: string | null;
  requirements: RequirementLike[] | null;
};
type VoiceRow = { style_features: StyleFeatures | null; banned_phrases: string[] | null };

/** Every entry that counts as evidence with its citable facts, under its true kind (T-844). */
async function loadEvidence(
  tx: Tx,
  userId: string,
  forModel: boolean,
): Promise<Pick<TailoringInputs, 'roles' | 'facts'>> {
  // RLS already limits these to the user; the user_id predicate keeps the intent explicit.
  // An imported project is a `projects` row that lists its facts; one typed by hand is an item.
  const roles = await tx.execute<RoleRow>(sql`
    SELECT id, title, employer, start_date::text AS start_date, end_date::text AS end_date,
           is_current, kind, about_work_hash
      FROM (SELECT id, title, employer, start_date, end_date, is_current, kind, about_work_hash
              FROM experience_items WHERE user_id = ${userId}
            UNION ALL
            SELECT id, name, NULL, NULL, NULL, false, 'project', NULL
              FROM projects WHERE user_id = ${userId}) AS e
     ORDER BY (kind = 'role') DESC, is_current DESC, end_date DESC NULLS FIRST,
              start_date DESC NULLS LAST, id`);
  // A fact two projects list belongs to the first of them, so it is offered once.
  const facts = await tx.execute<FactRow>(sql`
    SELECT f.id, coalesce(i.id, p.id) AS item_id, coalesce(i.kind, 'project') AS kind,
           f.text, f.metric_value, f.tools, f.about_work_hash
      FROM experience_facts f
      LEFT JOIN experience_items i ON i.id = f.experience_item_id AND i.user_id = ${userId}
      LEFT JOIN LATERAL (
             SELECT id FROM projects
              WHERE user_id = ${userId} AND f.id = ANY (fact_ids)
              ORDER BY id LIMIT 1) p ON f.experience_item_id IS NULL
     WHERE f.user_id = ${userId}
       AND coalesce(i.id, p.id) IS NOT NULL
       AND f.user_verified_at IS NOT NULL
       AND f.never_use = false
       AND f.text IS NOT NULL AND f.text <> ''
     ORDER BY f.id`);
  // T-741 D11: what goes to a model passes the screen again, or carries the person's mark. Rows
  // from before the gate have no mark. A refused entry takes its facts with it.
  const roleRows = forModel
    ? roles.rows.filter((r) => mayLeaveForModel([r.title, r.employer], r.about_work_hash))
    : roles.rows;
  const shown = new Set(roleRows.map((r) => r.id));
  const factRows = (
    forModel ? facts.rows.filter((f) => mayLeaveForModel([f.text], f.about_work_hash)) : facts.rows
  ).filter((f) => shown.has(f.item_id));
  return {
    roles: roleRows.map((r) => ({
      id: r.id,
      title: r.title,
      employer: r.employer,
      startDate: r.start_date,
      endDate: r.end_date,
      isCurrent: r.is_current,
      kind: r.kind,
    })),
    facts: factRows.map((f) => ({
      id: f.id,
      itemId: f.item_id,
      text: f.text,
      metricValue: f.metric_value,
      tools: forModel ? cleanWords(f.tools ?? []) : (f.tools ?? []),
      kind: f.kind,
    })),
  };
}

/** Null when the job does not exist. The caller's transaction must be the user's (`withUserTx`). */
export async function loadTailoringInputs(
  tx: Tx,
  userId: string,
  jobId: string,
): Promise<TailoringInputs | null> {
  const job = await tx.execute<JobRow>(sql`
    SELECT j.title, c.name AS company,
           (SELECT e.requirements FROM job_enrichments e
             WHERE e.content_hash = j.content_hash
             ORDER BY e.enrichment_version DESC LIMIT 1) AS requirements
      FROM jobs j LEFT JOIN companies c ON c.id = j.company_id
     WHERE j.id = ${jobId}`);
  const j = job.rows[0];
  if (j === undefined) return null;

  const { roles, facts } = await loadEvidence(tx, userId, true);
  const skills = await tx.execute<{ name: string }>(sql`
    SELECT name FROM skills WHERE user_id = ${userId} ORDER BY lower(name)`);
  const voice = await tx.execute<VoiceRow>(sql`
    SELECT style_features, banned_phrases FROM voice_profile
     WHERE user_id = ${userId} ORDER BY updated_at DESC LIMIT 1`);
  const v = voice.rows[0];

  return {
    roles,
    facts,
    skills: skills.rows.map((s) => s.name),
    posting: { title: j.title, company: j.company, requirements: j.requirements ?? [] },
    voice: { styleFeatures: v?.style_features ?? null, bannedPhrases: v?.banned_phrases ?? [] },
  };
}

export interface IntroInputs {
  readonly roles: TailoringInputs['roles'];
  readonly facts: TailoringInputs['facts'];
  readonly voice: TailoringInputs['voice'];
  /** Null when the answer is not for a posting (a fair table, a general introduction). */
  readonly posting: TailoringInputs['posting'] | null;
}

/**
 * What an introduction answer is made from (T-846): confirmed evidence that passes the model gate,
 * the person's voice and, when the answer is for a job, its posting. Call inside the user's
 * transaction. Null when a job id is given and the job does not exist.
 */
export async function loadIntroInputs(
  tx: Tx,
  userId: string,
  jobId: string | null,
): Promise<IntroInputs | null> {
  if (jobId !== null) {
    const t = await loadTailoringInputs(tx, userId, jobId);
    return t === null
      ? null
      : { roles: t.roles, facts: t.facts, voice: t.voice, posting: t.posting };
  }
  const { roles, facts } = await loadEvidence(tx, userId, true);
  const voice = await tx.execute<VoiceRow>(sql`
    SELECT style_features, banned_phrases FROM voice_profile
     WHERE user_id = ${userId} ORDER BY updated_at DESC LIMIT 1`);
  const v = voice.rows[0];
  return {
    roles,
    facts,
    posting: null,
    voice: { styleFeatures: v?.style_features ?? null, bannedPhrases: v?.banned_phrases ?? [] },
  };
}

export interface BaseResumeInputs {
  readonly roles: TailoringInputs['roles'];
  readonly facts: TailoringInputs['facts'];
  readonly skills: string[];
}

/**
 * What the first resume is made from (T-741 part 2): the same confirmed evidence and skills the
 * tailoring step reads, without a posting. Call inside the user's transaction.
 */
export async function loadBaseResumeInputs(tx: Tx, userId: string): Promise<BaseResumeInputs> {
  const { roles, facts } = await loadEvidence(tx, userId, false);
  const skills = await tx.execute<{ name: string }>(sql`
    SELECT name FROM skills WHERE user_id = ${userId} ORDER BY lower(name)`);
  return { roles, facts, skills: skills.rows.map((s) => s.name) };
}
