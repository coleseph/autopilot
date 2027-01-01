/** The account's half of a claim (T-869 D5, D6), always inside the user's transaction. */
import {
  AppError,
  type ClaimInput,
  type FactKey,
  type GuestOffer,
  type StartFacts,
} from '@autopilot/contracts';
import {
  claimPlaceName,
  claimStates,
  claimPlan,
  ELIGIBILITY_INTENT,
  freeProfileName,
  MAX_ACTIVE_PROFILES,
  type ClaimNames,
  type ClaimPlan,
  type EligibilityFact,
} from '@autopilot/core';
import {
  answeredIntents,
  auditEvents,
  enqueueOnboardingMatches,
  insertAnswerIfNone,
  loadClaimNames,
  onboardingSteps,
  profilePreferences,
  seniorityLevels,
  users,
  type Tx,
} from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';
import { eq } from 'drizzle-orm';
import type { ProfileCtx, ProfilesService } from '../profiles/types';
import { startConflict } from './session';

export type ClaimCtx = ProfileCtx;

export interface ClaimServices {
  readonly profiles: Pick<ProfilesService, 'create' | 'list'>;
}

const FACT_OF = new Map(Object.entries(ELIGIBILITY_INTENT).map(([fact, intent]) => [intent, fact]));
const factOf = (intentKey: string) => FACT_OF.get(intentKey as never) as EligibilityFact;

const namesFor = (tx: Tx, facts: StartFacts): Promise<ClaimNames> =>
  loadClaimNames(
    tx,
    facts.titles?.value ?? [],
    (facts.where?.value.places ?? []).map((p) => p.placeId),
  );

/** The facts in words, and what the account has already. Reads only. */
export async function offerView(
  tx: Tx,
  userId: string,
  services: ClaimServices,
  facts: StartFacts,
): Promise<Omit<GuestOffer, 'seen'>> {
  const names = await namesFor(tx, facts);
  const [person] = await tx.select({ email: users.email }).from(users).where(eq(users.id, userId));
  if (person === undefined) throw new AppError('not_found', 'Not found');
  const active = (await services.profiles.list(tx, userId, false)).length;
  const answered = await answeredIntents(tx, userId, Object.values(ELIGIBILITY_INTENT));
  const saved = (key: EligibilityFact) => answered.has(ELIGIBILITY_INTENT[key]);
  const { needsSponsorship, usPerson, clearance } = facts;
  const where = facts.where?.value;
  return {
    account: person.email,
    hasProfile: active > 0,
    atProfileLimit: active >= MAX_ACTIVE_PROFILES,
    titles: (facts.titles?.value ?? []).flatMap((id) => {
      const name = names.titles.get(id);
      return name === undefined ? [] : [{ id, name }];
    }),
    level: facts.level?.value ?? null,
    where: where
      ? {
          modes: where.modes,
          places: where.places.flatMap((p) => {
            const place = names.places.get(p.placeId);
            return place
              ? [{ id: p.placeId, name: claimPlaceName(place), radiusKm: p.radiusKm }]
              : [];
          }),
          states: claimStates(where.states).map((s) => s.text),
        }
      : null,
    lowestPay: facts.lowestPay?.value ?? null,
    workType: facts.workType?.value ?? null,
    needsSponsorship: needsSponsorship
      ? { value: needsSponsorship.value, saved: saved('needsSponsorship') }
      : null,
    usPerson: usPerson ? { value: usPerson.value, saved: saved('usPerson') } : null,
    clearance: clearance ? { value: clearance.value, saved: saved('clearance') } : null,
  };
}

async function levelId(tx: Tx, plan: ClaimPlan): Promise<string | null> {
  if (plan.level === null) return null;
  const [row] = await tx
    .select({ id: seniorityLevels.id })
    .from(seniorityLevels)
    .where(eq(seniorityLevels.key, plan.level));
  return row?.id ?? null;
}

/** Answers that were not there before. A saved one stays, whatever the visitor said. */
async function saveAnswers(tx: Tx, userId: string, plan: ClaimPlan): Promise<Set<FactKey>> {
  const saved = new Set<FactKey>();
  for (const { intentKey, value } of plan.answers)
    if (await insertAnswerIfNone(tx, userId, intentKey, value)) saved.add(factOf(intentKey));
  return saved;
}

/** Writes the profile, its preferences, the confirmed answers and the finished steps. Returns the profile. */
export async function saveClaim(
  tx: Tx,
  c: ClaimCtx,
  services: ClaimServices,
  facts: StartFacts,
  yes: ClaimInput['eligibility'],
): Promise<string> {
  const plan = claimPlan(facts, await namesFor(tx, facts), yes);
  if (plan === null) throw startConflict('needs_title');
  const active = await services.profiles.list(tx, c.userId, false);
  if (active.length >= MAX_ACTIVE_PROFILES) throw startConflict('profile_limit');
  const seniorityLevelId = await levelId(tx, plan);
  const profile = await services.profiles.create(tx, c, {
    name: freeProfileName(
      plan.profileName,
      active.map((p) => p.name),
    ),
    titles: plan.titleIds.map((titleId) => ({ titleId, seniorityLevelId })),
  });
  await tx
    .update(profilePreferences)
    .set({ ...plan.preferences, compCurrency: 'USD', compBasis: 'base' })
    .where(eq(profilePreferences.profileId, profile.id));
  const answers = await saveAnswers(tx, c.userId, plan);
  await tx
    .insert(onboardingSteps)
    .values(plan.steps.map((step) => ({ userId: c.userId, step, outcome: 'done' })))
    .onConflictDoNothing({ target: [onboardingSteps.userId, onboardingSteps.step] });
  // As after any "Set your targets": the first results must not wait for the fan-out (T-705 D2).
  if (plan.steps.includes('targets')) await enqueueOnboardingMatches(tx, c.userId, currentOrigin());
  const saved = plan.saved.filter((k) => !(k in ELIGIBILITY_INTENT) || answers.has(k));
  await tx.insert(auditEvents).values({
    userId: c.userId,
    actor: `user:${c.userId}`,
    action: 'guest.claimed',
    targetType: 'profile',
    targetId: profile.id,
    reason: saved.join(','),
    traceId: c.traceId,
    ...(c.sessionId === undefined ? {} : { sessionId: c.sessionId }),
  });
  return profile.id;
}

export async function discarded(tx: Tx, c: ClaimCtx): Promise<void> {
  await tx.insert(auditEvents).values({
    userId: c.userId,
    actor: `user:${c.userId}`,
    action: 'guest.discarded',
    traceId: c.traceId,
    ...(c.sessionId === undefined ? {} : { sessionId: c.sessionId }),
  });
}
