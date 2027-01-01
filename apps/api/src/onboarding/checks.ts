/**
 * What the server checks before it records a step as done (T-208, T-853 AC 2,
 * docs/design/T-853.md D1). Each check reads only whether a row exists, in the person's own RLS
 * transaction, never a value. A step that is a choice (autonomy is saved by its card, sending is
 * T-955's) still needs its choice to be saved; only the AI question is never recorded here.
 */
import type { OnboardingStep } from '@autopilot/core';
import type { Tx } from '@autopilot/db';
import { sql, type SQL } from 'drizzle-orm';
import type { AnswersService } from '../answers/types';

export type StepCheck = (tx: Tx, userId: string) => Promise<boolean>;

const exists =
  (query: (userId: string) => SQL): StepCheck =>
  async (tx, userId) =>
    (await tx.execute<{ ok: boolean }>(sql`SELECT EXISTS (${query(userId)}) AS ok`)).rows[0]?.ok ===
    true;

/** A fact the person has confirmed, or wrote themselves (T-741), that may be used. */
const usableFact = (userId: string) => sql`
  SELECT 1 FROM experience_facts
  WHERE user_id = ${userId} AND NOT never_use
    AND (user_verified_at IS NOT NULL OR origin = 'user')`;

const activeProfile = (userId: string) => sql`
  SELECT 1 FROM profiles WHERE user_id = ${userId} AND archived_at IS NULL`;

/** The first match run has finished for a profile (T-705): the first jobs are there. */
export const firstRunDone: StepCheck = exists(
  (u) => sql`${activeProfile(u)} AND last_matched_at IS NOT NULL`,
);

export function stepChecks(
  answers: Pick<AnswersService, 'selfIdComplete'>,
): Partial<Record<OnboardingStep, StepCheck>> {
  return {
    titles: exists(
      (u) => sql`
        SELECT 1 FROM profile_titles t JOIN profiles p ON p.id = t.profile_id
        WHERE t.user_id = ${u} AND p.archived_at IS NULL`,
    ),
    profile: exists(activeProfile),
    targets: exists((u) => sql`SELECT 1 FROM profile_preferences WHERE user_id = ${u}`),
    // A resume that was read to the end, or the start without one (T-741): a fact of their own.
    resume: exists(
      (u) => sql`
        SELECT 1 FROM resume_imports WHERE user_id = ${u} AND status IN ('review', 'done')
        UNION ALL ${usableFact(u)}`,
    ),
    // T-870 D1 row 3: one fact may be used, none waits to be confirmed, no import waits for review.
    fact_review: async (tx, userId) =>
      (await exists(usableFact)(tx, userId)) &&
      !(await exists(
        (u) => sql`
          SELECT 1 FROM experience_facts
          WHERE user_id = ${u} AND origin = 'resume' AND user_verified_at IS NULL AND NOT never_use
          UNION ALL SELECT 1 FROM resume_imports WHERE user_id = ${u} AND status = 'review'`,
      )(tx, userId)),
    // Every self-ID question must be answered, "I don't wish to answer" included (T-206 AC 1).
    standard_questions: (tx, userId) => answers.selfIdComplete(tx, userId),
    // No pack of role questions exists yet, so it can only be skipped (T-853 D1).
    title_pack: () => Promise.resolve(false),
    autonomy: exists(
      (u) => sql`
        SELECT 1 FROM profiles WHERE user_id = ${u} AND archived_at IS NULL AND autonomy IS NOT NULL
        UNION ALL SELECT 1 FROM user_settings WHERE user_id = ${u} AND default_autonomy IS NOT NULL`,
    ),
    inbox: exists(
      (u) => sql`SELECT 1 FROM gmail_connections WHERE user_id = ${u} AND status = 'active'`,
    ),
    extension: exists(
      (u) => sql`
        SELECT 1 FROM extension_pairings
        WHERE user_id = ${u} AND audience = 'extension' AND revoked_at IS NULL AND expires_at > now()`,
    ),
    // The first match run has finished for a profile (T-705): the first jobs are there.
    first_results: exists((u) => sql`${activeProfile(u)} AND last_matched_at IS NOT NULL`),
  };
}
