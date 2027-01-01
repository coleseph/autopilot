/**
 * The narrow count table of the start page (T-865 part 1, docs/design/T-865.md D2 and D3). One row
 * for each role that has a search row, written by refreshRoleSearch in the same transaction. It holds
 * facts about the posting only: nothing a visitor said ever reaches it.
 */
import { startEligibilityFlags } from '@autopilot/core';
import { sql } from 'drizzle-orm';
import { chunks } from './batch.js';
import { jsonRows } from './json-rows.js';
import { idArray } from './processing-stages.js';
import type { Tx } from './tx.js';

const LEVELS: ReadonlySet<string> = new Set([
  'intern',
  'junior',
  'mid',
  'senior',
  'staff',
  'principal',
  'distinguished',
  'manager',
  'senior_manager',
  'director',
  'senior_director',
  'vp',
  'c_level',
]);

/** The part of a search row the start page reads (job-search.ts passes its whole row). */
interface SearchRow {
  readonly titleId: string | null;
  readonly seniority: string | null;
  readonly sponsorship: string;
  readonly payMin: number | null;
  readonly payMax: number | null;
  readonly payCurrency: string | null;
  readonly remoteType: string | null;
  readonly remoteCountries: readonly string[];
  readonly placeIds: readonly string[];
  readonly countries: readonly string[];
  readonly firstListedAt: string;
}

export interface StartRoleInput {
  readonly roleId: string;
  readonly search: SearchRow;
  /** The primary posting's whole text: the flags are read from it, not from the cut search copy. */
  readonly description: string;
}

interface StartRoleRow {
  readonly titleId: string | null;
  readonly level: string | null;
  readonly refusesSponsor: boolean;
  readonly needsUsPerson: boolean;
  readonly needsClearance: boolean;
  readonly payTopUsd: number | null;
  readonly mode: 'remote' | 'hybrid' | 'onsite' | null;
  readonly remoteUs: boolean;
  readonly inUs: boolean;
  readonly placeIds: readonly string[];
  readonly states: readonly string[];
  readonly firstListedAt: string;
}

/** The stated top of the pay range, in US dollars a year; null when it is not stated or not in dollars. */
const payTop = (s: SearchRow): number | null =>
  s.payCurrency === 'USD' ? (s.payMax ?? s.payMin) : null;

function modeOf(s: SearchRow): StartRoleRow['mode'] {
  if (s.remoteType === 'remote' || s.remoteType === 'hybrid' || s.remoteType === 'onsite')
    return s.remoteType;
  return s.placeIds.length > 0 || s.countries.length > 0 ? 'onsite' : null;
}

function buildStartRow(
  { search: s, description }: StartRoleInput,
  canonicalTitleId: string | null,
  states: readonly string[],
): StartRoleRow {
  const flags = startEligibilityFlags(description);
  return {
    titleId: canonicalTitleId,
    level: s.seniority !== null && LEVELS.has(s.seniority) ? s.seniority : null,
    refusesSponsor: s.sponsorship === 'stated_no',
    needsUsPerson: flags.needsUsPerson,
    needsClearance: flags.needsClearance,
    payTopUsd: payTop(s),
    mode: modeOf(s),
    remoteUs:
      s.remoteType === 'remote' &&
      (s.remoteCountries.length === 0 || s.remoteCountries.includes('US')),
    inUs: s.countries.includes('US'),
    placeIds: s.placeIds,
    states,
    firstListedAt: s.firstListedAt,
  };
}

/** An alias row ("Software Developer") maps to the canonical title it stands for; any other row to itself. */
async function canonicalTitles(tx: Tx, titleIds: readonly string[]): Promise<Map<string, string>> {
  if (titleIds.length === 0) return new Map();
  const res = await tx.execute<{ id: string; canonical: string }>(sql`
    SELECT DISTINCT ON (a.id) a.id::text, c.id::text AS canonical
      FROM title_catalog a
      JOIN title_catalog c ON c.family_id = a.family_id AND c.source = 'overlay'
                          AND c.title = a.synonyms ->> 0
     WHERE a.source = 'overlay-alias' AND a.id = ANY(${idArray(titleIds)})
     ORDER BY a.id, c.id`);
  return new Map(res.rows.map((r) => [r.id, r.canonical]));
}

/** `US-TX` and so on, from every copy's locations, also where the city was not found. */
async function statesOf(tx: Tx, roleIds: readonly string[]): Promise<Map<string, string[]>> {
  const res = await tx.execute<{ role_id: string; states: string[] }>(sql`
    SELECT j.role_id::text, array_agg(DISTINCT l.region ORDER BY l.region) AS states
      FROM jobs j JOIN job_locations l ON l.job_id = j.id
     WHERE j.role_id = ANY(${idArray(roleIds)}) AND l.region LIKE 'US-%'
     GROUP BY j.role_id`);
  return new Map(res.rows.map((r) => [r.role_id, r.states]));
}

const START_CHUNK = 500;

/**
 * Brings the rows of these roles up to date, in the caller's transaction. Every role must already
 * have its search row. A row is rewritten only when a column moved.
 */
export async function writeStartRoles(tx: Tx, inputs: readonly StartRoleInput[]): Promise<void> {
  for (const part of chunks([...inputs], START_CHUNK)) {
    const aliases = await canonicalTitles(
      tx,
      part.flatMap((p) => (p.search.titleId === null ? [] : [p.search.titleId])),
    );
    const states = await statesOf(
      tx,
      part.map((p) => p.roleId),
    );
    const rows = part.map((p) => {
      const title = p.search.titleId;
      const canonical = title === null ? null : (aliases.get(title) ?? title);
      return {
        role_id: p.roleId,
        ...snake(buildStartRow(p, canonical, states.get(p.roleId) ?? [])),
      };
    });
    await tx.execute(sql`
      INSERT INTO start_roles (role_id, title_id, level, refuses_sponsor, needs_us_person,
        needs_clearance, pay_top_usd, mode, remote_us, in_us, place_ids, states, first_listed_at, hidden)
      SELECT role_id, title_id, level, refuses_sponsor, needs_us_person, needs_clearance, pay_top_usd,
             mode, remote_us, in_us, place_ids, states, first_listed_at, start_role_is_hidden(role_id)
        FROM jsonb_to_recordset(${jsonRows(rows)}::jsonb) AS x(
          role_id uuid, title_id uuid, level text, refuses_sponsor boolean, needs_us_person boolean,
          needs_clearance boolean, pay_top_usd bigint, mode text, remote_us boolean, in_us boolean,
          place_ids uuid[], states text[], first_listed_at timestamptz)
       ORDER BY role_id
      ON CONFLICT (role_id) DO UPDATE SET
        title_id = EXCLUDED.title_id, level = EXCLUDED.level,
        refuses_sponsor = EXCLUDED.refuses_sponsor, needs_us_person = EXCLUDED.needs_us_person,
        needs_clearance = EXCLUDED.needs_clearance, pay_top_usd = EXCLUDED.pay_top_usd,
        mode = EXCLUDED.mode, remote_us = EXCLUDED.remote_us, in_us = EXCLUDED.in_us,
        place_ids = EXCLUDED.place_ids, states = EXCLUDED.states,
        first_listed_at = EXCLUDED.first_listed_at, hidden = EXCLUDED.hidden
      WHERE (start_roles.title_id, start_roles.level, start_roles.refuses_sponsor,
             start_roles.needs_us_person, start_roles.needs_clearance, start_roles.pay_top_usd,
             start_roles.mode, start_roles.remote_us, start_roles.in_us, start_roles.place_ids,
             start_roles.states, start_roles.first_listed_at, start_roles.hidden)
        IS DISTINCT FROM (EXCLUDED.title_id, EXCLUDED.level, EXCLUDED.refuses_sponsor,
             EXCLUDED.needs_us_person, EXCLUDED.needs_clearance, EXCLUDED.pay_top_usd,
             EXCLUDED.mode, EXCLUDED.remote_us, EXCLUDED.in_us, EXCLUDED.place_ids,
             EXCLUDED.states, EXCLUDED.first_listed_at, EXCLUDED.hidden)`);
  }
}

function snake(r: StartRoleRow) {
  return {
    title_id: r.titleId,
    level: r.level,
    refuses_sponsor: r.refusesSponsor,
    needs_us_person: r.needsUsPerson,
    needs_clearance: r.needsClearance,
    pay_top_usd: r.payTopUsd,
    mode: r.mode,
    remote_us: r.remoteUs,
    in_us: r.inUs,
    place_ids: r.placeIds,
    states: r.states,
    first_listed_at: r.firstListedAt,
  };
}
