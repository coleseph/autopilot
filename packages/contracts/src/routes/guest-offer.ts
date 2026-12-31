import { z } from 'zod';
import { Id, strict } from '../common';
import { defineContract, type AuthPolicy } from '../route';
import { RADII_KM, START_LEVELS, START_WORK_MODES, StartPay, WORK_TYPES } from '../start';

/**
 * What this browser's visitor said before signing in, offered to the person who has just signed in
 * (T-869 D3). Nothing of it is in the account until they have seen it and saved it.
 */
export const CLEARANCE_LEVELS = ['Public Trust', 'Secret', 'Top Secret', 'Top Secret/SCI'] as const;

/** An answer the account has already. It stays: a claim never replaces one. */
const saved = z.boolean();

export const GuestOffer = z.object({
  /** Names the facts shown here. After any change it is another one, and a claim is 409 `offer_changed`. */
  seen: z.string(),
  /** The address the person signed in with: the page says whose account this goes to. */
  account: z.string(),
  hasProfile: z.boolean(),
  atProfileLimit: z.boolean(),
  titles: z.array(z.object({ id: Id, name: z.string() })),
  level: z.enum(START_LEVELS).nullable(),
  where: z
    .object({
      modes: z.array(z.enum(START_WORK_MODES)),
      places: z.array(
        z.object({
          id: Id,
          name: z.string(),
          radiusKm: z.union(RADII_KM.map((r) => z.literal(r))),
        }),
      ),
      /** Names of whole states, such as "Texas". */
      states: z.array(z.string()),
    })
    .nullable(),
  lowestPay: StartPay.nullable(),
  workType: z.array(z.enum(WORK_TYPES)).nullable(),
  /** Sent to employers later, so each needs its own yes in `eligibility`. */
  needsSponsorship: z.object({ value: z.boolean(), saved }).nullable(),
  usPerson: z.object({ value: z.boolean(), saved }).nullable(),
  clearance: z.object({ value: z.enum(['none', 'held']), saved }).nullable(),
});
export type GuestOffer = z.infer<typeof GuestOffer>;

export const GuestOfferAnswer = z.object({ offer: GuestOffer.nullable() });
export type GuestOfferAnswer = z.infer<typeof GuestOfferAnswer>;

export const ClaimInput = strict({
  seen: z.string().min(1).max(64),
  /** The answers the person confirmed one by one. A key that is missing is saved nowhere. */
  eligibility: strict({
    needsSponsorship: z.boolean().optional(),
    usPerson: z.boolean().optional(),
    clearance: z.enum(['none', ...CLEARANCE_LEVELS]).optional(),
  }).default({}),
});
export type ClaimInput = z.infer<typeof ClaimInput>;

/** `nothing`: no such visitor in this sign-in, whatever the reason. The person is signed in all the same. */
export const ClaimAnswer = z.discriminatedUnion('is', [
  z.object({ is: z.literal('claimed'), profileId: Id }),
  z.object({ is: z.literal('nothing') }),
]);
export type ClaimAnswer = z.infer<typeof ClaimAnswer>;

/** Why a claim was a 409, in `error.details[0].code`, beside `start_busy`. */
export const CLAIM_CONFLICTS = ['offer_changed', 'needs_title', 'profile_limit'] as const;
export type ClaimConflict = (typeof CLAIM_CONFLICTS)[number];

const AUTH: AuthPolicy = { kind: 'authenticated', audiences: ['web'] };

export const guestOfferGet = defineContract({
  id: 'guestOffer.get',
  method: 'GET',
  path: '/v1/guest-offer',
  response: GuestOfferAnswer,
  auth: AUTH,
  externalIo: true,
});

/** Saves the visitor's facts as a new profile and forgets the visitor, both or neither. */
export const guestOfferClaim = defineContract({
  id: 'guestOffer.claim',
  method: 'POST',
  path: '/v1/guest-offer',
  body: ClaimInput,
  response: ClaimAnswer,
  auth: AUTH,
  externalIo: true,
});

/** Forgets the visitor and writes nothing of theirs. */
export const guestOfferDiscard = defineContract({
  id: 'guestOffer.discard',
  method: 'DELETE',
  path: '/v1/guest-offer',
  response: GuestOfferAnswer,
  auth: AUTH,
  externalIo: true,
});
