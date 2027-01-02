/**
 * What fit scoring knows about the person: titles, preferences, eligibility answers, skills and
 * years of experience, read in the caller's user-scoped transaction (T-309 part 2). Split out of
 * match-repo.ts (T-818); behaviour is unchanged.
 */
import type {
  Eligibility,
  PreferredLocation,
  SeekerFacts,
  SeniorityKey,
  WorkMode,
  WorkTypeChoice,
} from '@autopilot/core';
import { cleanWords, SENIORITY_KEYS } from '@autopilot/core';
import { sql } from 'drizzle-orm';
import { widenCompanyIds } from './company-exclusions.js';
import type { Tx } from './tx.js';

const SENIORITY = new Set<string>(SENIORITY_KEYS);
export const asSeniority = (k: string | null): SeniorityKey | null =>
  k !== null && SENIORITY.has(k) ? (k as SeniorityKey) : null;
const WORK_TYPE_CHOICES = new Set<string>(['permanent', 'contract', 'internship']);
export const WORK_MODES = new Set<string>(['remote', 'hybrid', 'onsite']);

export interface SeekerLoad {
  readonly facts: SeekerFacts;
  /** Catalog titles of the profile, for title recall and the profile's query text. */
  readonly titleIds: readonly string[];
  readonly titleNames: readonly string[];
}

const yesNo = (v: string | undefined): boolean | null =>
  v === undefined
    ? null
    : /^y(es)?$/iu.test(v.trim())
      ? true
      : /^no?$/iu.test(v.trim())
        ? false
        : null;

/**
 * Eligibility from the user's own answers to risky intents (source `user` only: a pack default
 * or composed answer never decides a knockout). The profile's sponsorship preference wins when set.
 */
export function eligibilityFrom(
  answers: ReadonlyMap<string, string>,
  profileSponsorship: boolean | null,
): Eligibility {
  const noSponsorship = yesNo(answers.get('work_auth_no_sponsorship'));
  const sponsorship =
    profileSponsorship ??
    yesNo(answers.get('sponsorship_required')) ??
    (noSponsorship === null ? null : !noSponsorship);
  const clearanceRaw = answers.get('security_clearance')?.trim() ?? null;
  const clearance =
    clearanceRaw === null || clearanceRaw === ''
      ? null
      : /^(none|no|n\/?a|not applicable)$/iu.test(clearanceRaw)
        ? 'none'
        : clearanceRaw;
  return {
    sponsorshipRequired: sponsorship,
    usPerson: yesNo(answers.get('export_control')),
    clearance,
  };
}

/** Total years covered by the user's roles, overlaps merged; null without dated roles. */
export function yearsFromRoles(
  roles: readonly { start: string | null; end: string | null; isCurrent: boolean }[],
  now: Date,
): number | null {
  const spans = roles
    .filter((r) => r.start !== null)
    .map((r) => {
      const s = Date.parse(r.start ?? '');
      const e = r.isCurrent || r.end === null ? now.getTime() : Date.parse(r.end);
      return [s, Math.max(s, e)] as const;
    })
    .filter(([s, e]) => Number.isFinite(s) && Number.isFinite(e))
    .sort((a, b) => a[0] - b[0]);
  if (spans.length === 0) return null;
  let total = 0;
  let [cs, ce] = spans[0] ?? [0, 0];
  for (const [s, e] of spans.slice(1)) {
    if (s <= ce) ce = Math.max(ce, e);
    else {
      total += ce - cs;
      [cs, ce] = [s, e];
    }
  }
  total += ce - cs;
  return Math.round((total / (365.25 * 86_400_000)) * 10) / 10;
}

/** The user's own eligibility answers, skill names and past roles. */
async function loadAnswersSkillsRoles(tx: Tx, userId: string) {
  const answerRows = await tx.execute<{ key: string; value: string }>(sql`
    SELECT DISTINCT ON (qi.key) qi.key, a.value
    FROM answers a JOIN question_intents qi ON qi.id = a.intent_id
    WHERE a.user_id = ${userId} AND a.source = 'user' AND a.value IS NOT NULL
      AND qi.key IN ('sponsorship_required', 'work_auth_no_sponsorship', 'export_control', 'security_clearance')
    ORDER BY qi.key, a.updated_at DESC`);
  const answers = new Map(answerRows.rows.map((r) => [r.key, r.value]));

  const skillRows = await tx.execute<{ name: string }>(sql`
    SELECT name FROM skills WHERE user_id = ${userId}
    UNION
    SELECT DISTINCT unnest(tools) FROM experience_facts
      WHERE user_id = ${userId} AND never_use = false AND tools IS NOT NULL`);

  const roles = await tx.execute<{
    start_date: string | null;
    end_date: string | null;
    is_current: boolean;
  }>(sql`
    SELECT start_date::text, end_date::text, is_current FROM experience_items
    WHERE user_id = ${userId} AND kind = 'role'`);
  return { answers, skillRows, roles };
}

/** The profile's scoring inputs, or null when the profile is not the caller's or is archived. */
export async function loadSeekerFacts(
  tx: Tx,
  userId: string,
  profileId: string,
  now: Date,
): Promise<SeekerLoad | null> {
  const prof = await tx.execute<{ id: string }>(sql`
    SELECT id FROM profiles WHERE id = ${profileId} AND user_id = ${userId} AND archived_at IS NULL`);
  if (prof.rows.length === 0) return null;

  const titles = await tx.execute<{ title_id: string; title: string; level: string | null }>(sql`
    SELECT pt.title_id, tc.title, sl.key AS level
    FROM profile_titles pt
    JOIN title_catalog tc ON tc.id = pt.title_id
    LEFT JOIN seniority_levels sl ON sl.id = pt.seniority_level_id
    WHERE pt.profile_id = ${profileId} AND pt.user_id = ${userId}
    ORDER BY pt.priority NULLS LAST, tc.title`);

  const prefs = await tx.execute<{
    comp_floor: number | null;
    comp_target: number | null;
    comp_currency: string | null;
    locations: PreferredLocation[] | null;
    work_modes: string[] | null;
    work_types: string[] | null;
    relocation_ok: boolean | null;
    excluded_company_ids: string[] | null;
    visa_sponsorship_needed: boolean | null;
  }>(sql`
    SELECT comp_floor, comp_target, comp_currency, locations, work_modes, work_types, relocation_ok,
           excluded_company_ids, visa_sponsorship_needed
    FROM profile_preferences WHERE profile_id = ${profileId} AND user_id = ${userId}`);
  const p = prefs.rows[0];

  const { answers, skillRows, roles } = await loadAnswersSkillsRoles(tx, userId);

  const facts: SeekerFacts = {
    profileId,
    titles: titles.rows.map((t) => ({ titleId: t.title_id, seniority: asSeniority(t.level) })),
    compFloor: p?.comp_floor ?? null,
    compTarget: p?.comp_target ?? null,
    compCurrency: p?.comp_currency ?? 'USD',
    locations: p?.locations ?? [],
    workModes: (p?.work_modes ?? []).filter((m): m is WorkMode => WORK_MODES.has(m)),
    workTypes: (p?.work_types ?? []).filter((t): t is WorkTypeChoice => WORK_TYPE_CHOICES.has(t)),
    relocationOk: p?.relocation_ok ?? null,
    excludedCompanyIds: await widenCompanyIds(tx, p?.excluded_company_ids ?? []),
    eligibility: eligibilityFrom(answers, p?.visa_sponsorship_needed ?? null),
    // T-741 D11: a tool is free text from the person; only words the screen calls clean reach a query.
    skills: [
      ...new Set(cleanWords(skillRows.rows.map((s) => s.name.trim()).filter((s) => s !== ''))),
    ].sort(),
    yearsExperience: yearsFromRoles(
      roles.rows.map((r) => ({ start: r.start_date, end: r.end_date, isCurrent: r.is_current })),
      now,
    ),
  };
  return {
    facts,
    titleIds: titles.rows.map((t) => t.title_id),
    titleNames: titles.rows.map((t) => t.title),
  };
}
