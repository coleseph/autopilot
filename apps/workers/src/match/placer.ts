/**
 * The placer (T-956 part 4, docs/design/T-956.md section 6, "Placement"). After a profile's
 * matches are scored and placed, it reserves applications for the matches whose placement is
 * provisionally Auto, for a person whose approval names the profile. Nothing is sent here: a
 * reserved application is drafted, placed again with its form by the draft step, and checked once
 * more at the send, which the T-959 switch and the terms register still decide.
 *
 * One transaction per run: the approval row first (D10), then the person's cap lock inside
 * `reserveFromMatch`, which applies every check of the person's own "add" (caps, the company
 * cooldown, one application per role, a form that is read). The placer reserves under the actor
 * `worker:placer`, so a weak fit skips only what it reserved, and never more in a day than the
 * approval's daily limit or the profile's daily cap.
 */
import { SEND_APPROVAL_VERSION, type TraceOrigin } from '@autopilot/contracts';
import { matchStageCover } from '@autopilot/core';
import {
  loadPlacerCandidates,
  widenCompanyIds,
  loadProfileSettings,
  lockSendApproval,
  placerReservedToday,
  reserveFromMatch,
  type DataAccess,
} from '@autopilot/db';

/** Matches looked at in one run; the rest wait for the next match run. */
const PLACER_BATCH = 25;

export type PlacerOutcome =
  /** No active approval at the current text names this profile: nothing is reserved. */
  | { readonly status: 'not_approved' }
  | {
      readonly status: 'placed';
      readonly reserved: number;
      /** Candidates a reservation check refused (cooldown, role, form, a cap). */
      readonly refused: number;
    };

function utcDayStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

export function placeMatches(
  data: DataAccess,
  req: {
    readonly userId: string;
    readonly profileId: string;
    readonly now: Date;
    readonly trace: TraceOrigin;
  },
): Promise<PlacerOutcome> {
  const { userId, profileId, now } = req;
  return data.withSystemTx(
    { scope: 'workflow_step', userId, reason: 'match placer', trace: req.trace },
    async (tx): Promise<PlacerOutcome> => {
      const approval = await lockSendApproval(tx, userId);
      const cover = matchStageCover(
        approval,
        { profileId, companyId: null },
        SEND_APPROVAL_VERSION,
      );
      const profile = await loadProfileSettings(tx, userId, profileId);
      if (approval === null || !cover.covered || profile === null)
        return { status: 'not_approved' };
      // The person chose to review, or to apply by hand: the placer takes nothing for them.
      if (profile.settings.autonomy !== 'auto')
        return { status: 'placed', reserved: 0, refused: 0 };
      const { scope } = approval;
      // The approval's limit is the person's, across every profile it names, and what they sent
      // themselves today takes its places too (T-1010); the cap is this profile's own. Counted
      // under the approval lock, so two profiles' runs cannot both take it.
      const today = await placerReservedToday(tx, userId, profileId, utcDayStart(now));
      let left = Math.min(
        scope.dailyLimit - today.person,
        profile.settings.dailyCap - today.profile,
      );
      if (left <= 0) return { status: 'placed', reserved: 0, refused: 0 };
      const candidates = await loadPlacerCandidates(tx, userId, profileId, {
        minFit: scope.minFit,
        excludedCompanyIds: await widenCompanyIds(tx, scope.excludedCompanyIds),
        limit: PLACER_BATCH,
      });
      let reserved = 0;
      let refused = 0;
      for (const matchId of candidates) {
        if (left <= 0) break;
        const r = await reserveFromMatch(tx, {
          userId,
          matchId,
          by: 'placer',
          now,
          trace: req.trace,
        });
        if (r.ok && r.created) {
          reserved += 1;
          left -= 1;
          continue;
        }
        if (r.ok) continue;
        refused += 1;
        // A daily or weekly cap of the person is reached: no later candidate can pass either.
        if (r.refusal.code === 'daily_cap' || r.refusal.code === 'weekly_cap') break;
      }
      return { status: 'placed', reserved, refused };
    },
  );
}
