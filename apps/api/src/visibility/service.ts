import type { VisibilitySeen, VisibilityView } from '@autopilot/contracts';
import {
  changeVisibility,
  optIn,
  readMyCard,
  readVisibility,
  renewVisibility,
  suggestBlocks,
  withdrawVisibility,
  type RefreshOutcome,
  type Tx,
} from '@autopilot/db';
import { sql } from 'drizzle-orm';
import { AppError } from '@autopilot/contracts';
import type { UserTx } from '../deps';
import type { VisibilityService } from './types';

/**
 * Holds the person's visibility row until the transaction ends, then refuses a write made from a
 * screen that no longer matches it (stopped, expired or a block list changed somewhere else).
 * Nothing is written on a refusal.
 */
async function requireSeen(tx: Tx, userId: string, seen: VisibilitySeen): Promise<void> {
  await tx.execute(sql`SELECT 1 FROM candidate_visibility WHERE user_id = ${userId} FOR UPDATE`);
  const state = await readVisibility(tx, userId);
  const now = [...new Set(state.blocks.map((b) => b.companyId))].sort();
  const was = [...new Set(seen.blockedCompanyIds)].sort();
  const same =
    (state.visibility?.status ?? 'off') === seen.status &&
    now.length === was.length &&
    now.every((id, i) => id === was[i]);
  if (!same)
    throw new AppError('conflict', 'Your visibility changed somewhere else', [
      { path: 'seen', code: 'changed_elsewhere' },
    ]);
}

const db = (tx: UserTx): Tx => tx as Tx;
const NO_FACTS = {
  skills: false,
  region: false,
  workModes: false,
  relocationOk: false,
  activeThisMonth: false,
};

function heldReason(outcome: RefreshOutcome | null): VisibilityView['heldReason'] {
  return outcome?.status === 'held' ? outcome.reason : null;
}

/**
 * Builds the response from the person's own rows. `outcome` is the result of the write that just ran,
 * when there was one; a plain read says a card is held back by its own `shown` flag.
 */
async function view(
  tx: Tx,
  userId: string,
  outcome: RefreshOutcome | null,
): Promise<VisibilityView> {
  const state = await readVisibility(tx, userId);
  const v = state.visibility;
  const card = v?.status === 'active' ? await readMyCard(tx) : null;
  const names =
    state.blocks.length === 0
      ? []
      : (
          await tx.execute<{ id: string; name: string }>(sql`
            SELECT id, name FROM companies
            WHERE id = ANY(ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(state.blocks.map((b) => b.companyId))}::jsonb)::uuid))`)
        ).rows;
  const byId = new Map(names.map((n) => [n.id, n.name]));
  return {
    status: v?.status ?? 'off',
    chosenFacts: v?.chosenFacts ?? NO_FACTS,
    optedInAt: v?.optedInAt?.toISOString() ?? null,
    expiresAt: v?.expiresAt?.toISOString() ?? null,
    card,
    heldReason: heldReason(outcome) ?? (card !== null && !card.shown ? 'too_few_in_group' : null),
    blocks: state.blocks.map((b) => ({
      companyId: b.companyId,
      name: byId.get(b.companyId) ?? '',
      source: b.source,
    })),
  };
}

export function createVisibilityService(): VisibilityService {
  return {
    get: (tx, userId) => view(db(tx), userId, null),
    async put(tx, userId, input) {
      const t = db(tx);
      await requireSeen(t, userId, input.seen);
      const ids = [...new Set(input.blocks.map((b) => b.companyId))];
      if (ids.length > 0) {
        const known = await t.execute<{ n: number }>(
          sql`SELECT count(*)::int AS n FROM companies
              WHERE id = ANY(ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)::uuid))`,
        );
        if ((known.rows[0]?.n ?? 0) !== ids.length)
          throw new AppError('invalid_request', 'A company in the block list does not exist');
      }
      const cur = (await readVisibility(t, userId)).visibility;
      const args = { chosen: input.chosenFacts, blocks: input.blocks };
      const outcome =
        cur?.status === 'active'
          ? await changeVisibility(t, userId, args)
          : (await optIn(t, userId, args)).outcome;
      return view(t, userId, outcome);
    },
    async renew(tx, userId) {
      const t = db(tx);
      const done = await renewVisibility(t, userId);
      return done === null ? null : view(t, userId, done.outcome);
    },
    async withdraw(tx, userId) {
      const t = db(tx);
      await withdrawVisibility(t, userId);
      return view(t, userId, null);
    },
    async blockSuggestions(tx, userId) {
      const s = await suggestBlocks(db(tx), userId);
      return { matches: [...s.matches], unmatched: [...s.unmatched] };
    },
  };
}
