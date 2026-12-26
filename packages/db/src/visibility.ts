/**
 * Candidate visibility, the card writer (T-975 part 1, docs/design/T-975.md D3 and D4).
 * `refreshCard` is the only code that writes a shared candidate card. It runs in the candidate's own
 * transaction: it reads the candidate's facts under their row-level security, lets the pure builder in
 * packages/core pick the coarsest card that keeps them in a group of at least K, and hands the result to
 * `app_visibility_write_card`, which takes the user from the session and re-checks K itself.
 */
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  bandOfRank,
  buildCard,
  ChosenFacts,
  normaliseSkill,
  WORK_MODES,
  type BuiltCard,
  type CardWorkMode,
  type CardFacts,
  type CardTuple,
  type RegionLadder,
} from '@autopilot/core';
import type { Tx } from './tx.js';

export type RefreshOutcome =
  | { readonly status: 'card'; readonly cardId: string; readonly card: BuiltCard }
  | { readonly status: 'held'; readonly reason: 'too_few_in_group'; readonly cardId: string }
  | { readonly status: 'held'; readonly reason: 'incomplete_profile' }
  | { readonly status: 'inactive' };

const SavedLocation = z
  .object({
    kind: z.enum(['remote', 'city', 'state']),
    city: z.string().nullable().optional(),
    region: z.string().nullable().optional(),
    country: z.string().nullable().optional(),
  })
  .loose();

const slug = (s: string): string =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);

/** Region from the first saved place that is a city or a state. A remote-only list has no region. */
export function regionOf(locations: unknown): RegionLadder | null {
  const parsed = z.array(SavedLocation).safeParse(locations);
  if (!parsed.success) return null;
  for (const l of parsed.data) {
    if (l.kind === 'remote') continue;
    const country = slug(l.country ?? 'US').toUpperCase() || 'US';
    const state = l.region ? slug(l.region).toUpperCase() : '';
    if (state === '') return { country, state: null, metro: null };
    const city = l.kind === 'city' && l.city ? slug(l.city) : '';
    return { country, state, metro: city === '' ? null : city };
  }
  return null;
}

interface FactRows {
  readonly family: string | null;
  readonly rank: number | null;
  readonly locations: unknown;
  readonly workModes: string[] | null;
  readonly relocationOk: boolean | null;
  readonly lastActiveAt: Date | null;
}

async function readFacts(tx: Tx, userId: string): Promise<FactRows> {
  const t = await tx.execute<{ family_id: string; rank: number | null }>(sql`
    SELECT tc.family_id, sl.rank
    FROM profile_titles pt
    JOIN profiles p ON p.id = pt.profile_id AND p.archived_at IS NULL
    JOIN title_catalog tc ON tc.id = pt.title_id
    LEFT JOIN seniority_levels sl ON sl.id = pt.seniority_level_id
    WHERE pt.user_id = ${userId}
    ORDER BY p.is_default DESC, pt.priority ASC NULLS LAST, pt.created_at ASC
    LIMIT 1`);
  const pref = await tx.execute<{
    locations: unknown;
    work_modes: string[] | null;
    relocation_ok: boolean | null;
  }>(sql`
    SELECT pp.locations, pp.work_modes, pp.relocation_ok
    FROM profile_preferences pp JOIN profiles p ON p.id = pp.profile_id AND p.archived_at IS NULL
    WHERE pp.user_id = ${userId}
    ORDER BY p.is_default DESC, pp.created_at ASC LIMIT 1`);
  const u = await tx.execute<{ last_active_at: Date | null }>(
    sql`SELECT last_active_at FROM users WHERE id = ${userId}`,
  );
  return {
    family: t.rows[0]?.family_id ?? null,
    rank: t.rows[0]?.rank ?? null,
    locations: pref.rows[0]?.locations ?? null,
    workModes: pref.rows[0]?.work_modes ?? null,
    relocationOk: pref.rows[0]?.relocation_ok ?? null,
    lastActiveAt: u.rows[0]?.last_active_at ?? null,
  };
}

const ACTIVE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export async function refreshCard(
  tx: Tx,
  userId: string,
  now: Date = new Date(),
): Promise<RefreshOutcome> {
  const vis = await tx.execute<{ status: string; chosen_facts: unknown; card_id: string | null }>(
    sql`SELECT status, chosen_facts, card_id FROM candidate_visibility WHERE user_id = ${userId}`,
  );
  const row = vis.rows[0];
  const chosen = ChosenFacts.safeParse(row?.chosen_facts);
  if (row === undefined || row.status !== 'active' || !chosen.success) {
    await tx.execute(sql`SELECT app_visibility_write_card(NULL::jsonb)`);
    return { status: 'inactive' };
  }
  const f = await readFacts(tx, userId);
  const band = bandOfRank(f.rank);
  if (f.family === null || band === null) {
    await tx.execute(sql`SELECT app_visibility_write_card(NULL::jsonb)`);
    return { status: 'held', reason: 'incomplete_profile' };
  }
  const skills = await tx.execute<{ name: string }>(
    sql`SELECT name FROM skills WHERE user_id = ${userId}`,
  );
  const modes = (f.workModes ?? []).filter((m): m is CardWorkMode =>
    (WORK_MODES as readonly string[]).includes(m),
  );
  const facts: CardFacts = {
    roleFamilyId: f.family,
    levelBand: band,
    skillKeys: skills.rows.map((r) => normaliseSkill(r.name)),
    region: regionOf(f.locations),
    workModes: modes,
    relocationOk: f.relocationOk,
    activeThisMonth:
      f.lastActiveAt !== null && now.getTime() - f.lastActiveAt.getTime() <= ACTIVE_WINDOW_MS,
    chosen: chosen.data,
  };
  const outcome = await buildCard(facts, (tuple) => countMatching(tx, tuple, row.card_id));
  const held = outcome.kind === 'held';
  const res = await tx.execute<{ id: string }>(
    sql`SELECT app_visibility_write_card(${JSON.stringify(outcome.card)}::jsonb, ${held}) AS id`,
  );
  const cardId = res.rows[0]?.id;
  if (cardId === undefined) throw new Error('card writer returned no id');
  // A held card is stored, so it counts toward its group, but no employer can see it.
  if (outcome.kind === 'held') return { status: 'held', reason: outcome.reason, cardId };
  return { status: 'card', cardId, card: outcome.card };
}

/** Other live cards a filter for exactly this tuple returns. The caller's own card is left out. */
export async function countMatching(
  tx: Tx,
  t: CardTuple,
  ownCardId: string | null,
): Promise<number> {
  const res = await tx.execute<{ n: number }>(sql`
    SELECT app_visibility_match_count(${t.roleFamilyId}::uuid, ${t.levelBand}, ${t.regionCode},
      ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(t.skillKeys)}::jsonb)),
      ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(t.workModes)}::jsonb)), ${ownCardId}::uuid) AS n`);
  return res.rows[0]?.n ?? 0;
}

/** The 15-minute counts refresh. Runs in the `visibility_stats` system scope. */
export async function refreshCardStats(tx: Tx): Promise<number> {
  const res = await tx.execute<{ n: number }>(sql`SELECT app_visibility_refresh_stats() AS n`);
  return res.rows[0]?.n ?? 0;
}
