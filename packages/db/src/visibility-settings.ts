/**
 * The candidate's side of visibility (T-975 part 3, docs/design/T-975.md D1, D2, D5, D6): opt in,
 * change facts, renew, withdraw, and the block-list suggestions. Every function runs in the
 * candidate's own transaction under their row-level security and ends by calling `refreshCard`, the
 * only writer of a shared card. A card id never survives an opt-in, a renewal or a withdrawal (D3):
 * the old card is deleted first, so the next card gets a new id.
 *
 * Audit rows carry event names and counts only, never a block-list company or a fact value.
 */
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { ChosenFacts, normalizeCompanyName } from '@autopilot/core';
import { refreshCard, type RefreshOutcome } from './visibility.js';
import { auditEvents } from './schema/platform.js';
import type { Tx } from './tx.js';

/** How long one opt-in or renewal lasts (D1). */
export const VISIBILITY_DAYS = 60;
const DAY_MS = 24 * 60 * 60 * 1000;

export const BlockSource = z.enum(['current_job', 'past_job', 'added']);
export type BlockSource = z.infer<typeof BlockSource>;

export const BlockEntry = z.object({ companyId: z.uuid(), source: BlockSource }).strict();
export type BlockEntry = z.infer<typeof BlockEntry>;

export interface VisibilityRow {
  readonly status: 'active' | 'expired' | 'withdrawn';
  readonly chosenFacts: ChosenFacts;
  readonly optedInAt: Date | null;
  readonly expiresAt: Date | null;
  readonly withdrawnAt: Date | null;
}

export interface VisibilityState {
  /** Null until the person has ever opted in. */
  readonly visibility: VisibilityRow | null;
  readonly blocks: readonly BlockEntry[];
}

export interface BlockSuggestion {
  readonly companyId: string;
  readonly name: string;
  readonly source: 'current_job' | 'past_job';
}

export interface BlockSuggestions {
  readonly matches: readonly BlockSuggestion[];
  /** Employer texts with no company of ours: shown as "add it by search", never blocked silently (D6). */
  readonly unmatched: readonly string[];
}

/** Raw rows give timestamps as strings or dates, by driver. */
const date = (v: Date | string | null): Date | null => (v === null ? null : new Date(v));

const actor = (userId: string): string => `user:${userId}`;

async function audit(tx: Tx, userId: string, action: string, counts: object): Promise<void> {
  await tx.insert(auditEvents).values({
    userId,
    actor: actor(userId),
    action,
    targetType: 'candidate_visibility',
    targetId: userId,
    reason: JSON.stringify(counts),
  });
}

export async function readVisibility(tx: Tx, userId: string): Promise<VisibilityState> {
  const v = await tx.execute<{
    status: VisibilityRow['status'];
    chosen_facts: unknown;
    opted_in_at: Date | string | null;
    expires_at: Date | string | null;
    withdrawn_at: Date | string | null;
  }>(sql`SELECT status, chosen_facts, opted_in_at, expires_at, withdrawn_at
         FROM candidate_visibility WHERE user_id = ${userId}`);
  const b = await tx.execute<{ company_id: string; source: BlockSource }>(
    sql`SELECT company_id, source FROM candidate_visibility_blocks WHERE user_id = ${userId}
        ORDER BY created_at, id`,
  );
  const row = v.rows[0];
  const chosen = ChosenFacts.safeParse(row?.chosen_facts);
  return {
    visibility:
      row === undefined || !chosen.success
        ? null
        : {
            status: row.status,
            chosenFacts: chosen.data,
            optedInAt: date(row.opted_in_at),
            expiresAt: date(row.expires_at),
            withdrawnAt: date(row.withdrawn_at),
          },
    blocks: b.rows.map((r) => ({ companyId: r.company_id, source: r.source })),
  };
}

async function replaceBlocks(
  tx: Tx,
  userId: string,
  blocks: readonly BlockEntry[],
): Promise<number> {
  const unique = [...new Map(blocks.map((b) => [b.companyId, b])).values()];
  await tx.execute(sql`DELETE FROM candidate_visibility_blocks WHERE user_id = ${userId}`);
  for (const b of unique)
    await tx.execute(sql`INSERT INTO candidate_visibility_blocks (user_id, company_id, source)
      VALUES (${userId}, ${b.companyId}::uuid, ${b.source})`);
  return unique.length;
}

/** Deletes the card and clears its id, so the next card is a new one (D3). */
async function dropCard(tx: Tx): Promise<void> {
  await tx.execute(sql`SELECT app_visibility_write_card(NULL::jsonb)`);
}

export interface OptInInput {
  readonly chosen: ChosenFacts;
  readonly blocks: readonly BlockEntry[];
  readonly now?: Date;
}

export interface OptInResult {
  readonly expiresAt: Date;
  readonly outcome: RefreshOutcome;
}

/** Opt in, or start again after a stop or an expiry: a new 60 days, a new card id, reminders reset. */
export async function optIn(tx: Tx, userId: string, input: OptInInput): Promise<OptInResult> {
  const now = input.now ?? new Date();
  const expiresAt = new Date(now.getTime() + VISIBILITY_DAYS * DAY_MS);
  const chosen = ChosenFacts.parse(input.chosen);
  // The old card goes first, under the old row, so the new card cannot reuse its id.
  await dropCard(tx);
  await tx.execute(sql`
    INSERT INTO candidate_visibility (user_id, status, chosen_facts, opted_in_at, expires_at, withdrawn_at,
                                      card_id, reminders_sent)
    VALUES (${userId}, 'active', ${JSON.stringify(chosen)}::jsonb, ${now}, ${expiresAt}, NULL, NULL, 0)
    ON CONFLICT (user_id) DO UPDATE SET status = 'active', chosen_facts = EXCLUDED.chosen_facts,
      opted_in_at = EXCLUDED.opted_in_at, expires_at = EXCLUDED.expires_at, withdrawn_at = NULL,
      card_id = NULL, reminders_sent = 0`);
  const blocked = await replaceBlocks(tx, userId, input.blocks);
  const outcome = await refreshCard(tx, userId, now);
  await audit(tx, userId, 'visibility.opt_in', {
    facts: Object.entries(chosen)
      .filter(([, on]) => on)
      .map(([k]) => k),
    blocked,
  });
  return { expiresAt, outcome };
}

/** Change the chosen facts or the block list of an active visibility. The 60 days do not restart. */
export async function changeVisibility(
  tx: Tx,
  userId: string,
  input: {
    readonly chosen: ChosenFacts;
    readonly blocks: readonly BlockEntry[];
    readonly now?: Date;
  },
): Promise<RefreshOutcome | null> {
  const state = await readVisibility(tx, userId);
  if (state.visibility?.status !== 'active') return null;
  const chosen = ChosenFacts.parse(input.chosen);
  await tx.execute(
    sql`UPDATE candidate_visibility SET chosen_facts = ${JSON.stringify(chosen)}::jsonb WHERE user_id = ${userId}`,
  );
  const blocked = await replaceBlocks(tx, userId, input.blocks);
  const outcome = await refreshCard(tx, userId, input.now);
  await audit(tx, userId, 'visibility.change', { blocked });
  return outcome;
}

/** One tap: a new 60 days and a new card id. Only a visibility that is still active can renew. */
export async function renewVisibility(
  tx: Tx,
  userId: string,
  now: Date = new Date(),
): Promise<OptInResult | null> {
  const state = await readVisibility(tx, userId);
  const v = state.visibility;
  if (v?.status !== 'active' || v.expiresAt === null || v.expiresAt <= now) return null;
  const expiresAt = new Date(now.getTime() + VISIBILITY_DAYS * DAY_MS);
  await dropCard(tx);
  await tx.execute(sql`UPDATE candidate_visibility SET expires_at = ${expiresAt}, reminders_sent = 0
    WHERE user_id = ${userId}`);
  const outcome = await refreshCard(tx, userId, now);
  await audit(tx, userId, 'visibility.renew', { blocked: state.blocks.length });
  return { expiresAt, outcome };
}

/**
 * Stop: the card is deleted in this transaction (D5). Open invitations to the card are cancelled by
 * T-977's table once it exists; until then there are none to cancel.
 */
export async function withdrawVisibility(
  tx: Tx,
  userId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const state = await readVisibility(tx, userId);
  if (state.visibility?.status !== 'active') return false;
  await tx.execute(sql`UPDATE candidate_visibility SET status = 'withdrawn', withdrawn_at = ${now}
    WHERE user_id = ${userId}`);
  await dropCard(tx);
  await audit(tx, userId, 'visibility.withdraw', {});
  return true;
}

/**
 * The pre-filled block list (D6): each experience employer is matched to a company by its normalised
 * name, exactly. A current job is ticked "current_job"; the rest are "past_job".
 */
export async function suggestBlocks(tx: Tx, userId: string): Promise<BlockSuggestions> {
  const jobs = await tx.execute<{ employer: string | null; is_current: boolean }>(
    sql`SELECT employer, is_current FROM experience_items
        WHERE user_id = ${userId} AND employer IS NOT NULL AND btrim(employer) <> ''`,
  );
  const wanted = new Map<string, { text: string; current: boolean }>();
  for (const j of jobs.rows) {
    const key = normalizeCompanyName(j.employer ?? '');
    if (key === '') continue;
    const prev = wanted.get(key);
    wanted.set(key, {
      text: prev?.text ?? j.employer ?? '',
      current: (prev?.current ?? false) || j.is_current,
    });
  }
  if (wanted.size === 0) return { matches: [], unmatched: [] };
  const keys = [...wanted.keys()];
  const found = await tx.execute<{ id: string; name: string; normalized_name: string }>(sql`
    SELECT id, name, normalized_name FROM companies
    WHERE normalized_name = ANY(ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(keys)}::jsonb)))
    ORDER BY normalized_name, id`);
  // Every company of the name, twins included: a twin without a domain must not hide the real one (D6).
  const byKey = new Map<string, { id: string; name: string }[]>();
  for (const r of found.rows)
    byKey.set(r.normalized_name, [...(byKey.get(r.normalized_name) ?? []), r]);
  const matches: BlockSuggestion[] = [];
  const unmatched: string[] = [];
  for (const [key, w] of wanted) {
    const cs = byKey.get(key) ?? [];
    if (cs.length === 0) unmatched.push(w.text);
    for (const c of cs)
      matches.push({
        companyId: c.id,
        name: c.name,
        source: w.current ? 'current_job' : 'past_job',
      });
  }
  return { matches, unmatched };
}

export interface ExpiryReport {
  readonly expired: number;
  readonly cardsRemoved: number;
  readonly lagSeconds: number;
}

const ExpiryRow = z.object({
  expired: z.number().int(),
  cardsRemoved: z.number().int(),
  lagSeconds: z.number().int(),
});

/** The every-minute sweep. Runs in the `visibility_expire` system scope. */
export async function expireCards(tx: Tx): Promise<ExpiryReport> {
  const res = await tx.execute<{ r: unknown }>(sql`SELECT app_visibility_expire() AS r`);
  return ExpiryRow.parse(res.rows[0]?.r);
}

export interface DueReminder {
  readonly userId: string;
  /** 1 = the 7-day reminder, 2 = the 1-day reminder. */
  readonly step: 1 | 2;
}

/** Users whose visibility ends soon. Each call marks what it returns, so a reminder goes out once. */
export async function dueReminders(tx: Tx): Promise<DueReminder[]> {
  const res = await tx.execute<{ user_id: string; step: number }>(
    sql`SELECT user_id, step FROM app_visibility_due_reminders()`,
  );
  return res.rows.map((r) => ({ userId: r.user_id, step: r.step === 2 ? 2 : 1 }));
}

export const CardPreview = z.object({
  /** False while the card is held back (too few people in its group) or past its end. */
  shown: z.boolean(),
  roleFamily: z.string(),
  levelBand: z.enum(['entry', 'mid', 'senior', 'staff_plus']),
  regionCode: z.string().nullable(),
  skillKeys: z.array(z.string()),
  workModes: z.array(z.enum(['remote', 'hybrid', 'onsite'])),
  relocationOk: z.boolean().nullable(),
  activeThisMonth: z.boolean().nullable(),
});
export type CardPreview = z.infer<typeof CardPreview>;

/** The caller's own card as an employer would see it, or null when none stands. */
export async function readMyCard(tx: Tx): Promise<CardPreview | null> {
  const res = await tx.execute<{ c: unknown }>(sql`SELECT app_visibility_my_card() AS c`);
  const c = res.rows[0]?.c;
  return c === null || c === undefined ? null : CardPreview.parse(c);
}
