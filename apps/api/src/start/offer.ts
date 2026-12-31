/**
 * What a visitor said, offered to the person who signs in from the same browser (T-869). Sign-in only binds an
 * offer to the session. The person sees the facts and saves or discards them; saving is one database
 * transaction that removes the visitor's row and writes the profile, so there is never half of each.
 */
import { AppError, type ClaimInput, type GuestOfferAnswer } from '@autopilot/contracts';
import { confirmsFacts } from '@autopilot/core';
import type { DataAccessHandle } from '@autopilot/db';
import type { KvStore } from '@autopilot/kv';
import { defineCounter, errorClassOf } from '@autopilot/observability';
import { safeEqual } from '../auth/cookies';
import type { Logger } from '../deps';
import { createBinding, isEmpty, offerName } from './offer-bind';
import type { GuestOfferService, OfferCaller } from './offer-types';
import { discarded, offerView, saveClaim, type ClaimServices } from './claim-store';
import { seenMark, startConflict, type Guest, type GuestSessions } from './session';

export const startClaims = defineCounter({
  name: 'start.claim',
  description: 'What people did with what their browser had said before they signed in',
  unit: '1',
  attributes: ['outcome'],
  outcomes: ['claimed', 'nothing', 'refused', 'discarded', 'failed'],
});

export interface GuestOfferDeps {
  readonly isOpen: () => Promise<boolean>;
  readonly sessions: GuestSessions;
  readonly kv: KvStore;
  readonly data: Pick<DataAccessHandle, 'withClaimTx' | 'withUserTx'>;
  readonly services: ClaimServices;
  /** Keys the mark in the sign-in state. */
  readonly markKey: string;
  readonly logger: Logger;
}

const NO_OFFER: GuestOfferAnswer = { offer: null };

type Failed = (step: 'bind' | 'tidy' | 'claim' | 'audit', err?: unknown) => void;

/** After the row is gone nothing can be read any more, so what fails here only leaves names behind. */
const forgetOffer = async (
  d: GuestOfferDeps,
  caller: OfferCaller,
  guest: Guest,
  failed: Failed,
) => {
  // The key first: from there nobody can read it, whatever fails next (T-863 D4).
  await d.sessions.drop(guest).then(
    (gone) => {
      if (!gone) failed('tidy');
    },
    (err: unknown) => {
      failed('tidy', err);
    },
  );
  await d.kv.delete(offerName(caller.sessionId ?? '')).catch((err: unknown) => {
    failed('tidy', err);
  });
};

/** The visitor of this browser, when this session was offered exactly that one. */
async function offered(d: GuestOfferDeps, caller: OfferCaller): Promise<Guest | null> {
  if (!(await d.isOpen())) throw new AppError('not_found', 'Not found');
  if (caller.sessionId === undefined) return null;
  const guest = await d.sessions.find(caller.token);
  if (guest === null) return null;
  return (await d.kv.get(offerName(caller.sessionId))) === guest.id ? guest : null;
}

/** One transaction: the visitor's row goes and the profile comes. Null when there was no row. */
const claimRow = (d: GuestOfferDeps, caller: OfferCaller, guest: Guest, input: ClaimInput) =>
  d.data.withClaimTx(
    { guestId: guest.id, userId: caller.userId },
    (tx) => d.sessions.take(tx, guest),
    (tx, { facts }) => {
      if (!confirmsFacts(facts, input.eligibility)) throw startConflict('offer_changed');
      return saveClaim(tx, caller, d.services, facts, input.eligibility);
    },
  );

async function readOffer(d: GuestOfferDeps, caller: OfferCaller): Promise<GuestOfferAnswer> {
  const guest = await offered(d, caller);
  if (guest === null) return NO_OFFER;
  const { state } = await d.sessions.read(guest);
  if (isEmpty(state)) return NO_OFFER;
  const view = await d.data.withUserTx(caller.userId, (tx) =>
    offerView(tx, caller.userId, d.services, state.facts),
  );
  return { offer: { ...view, seen: seenMark(guest) } };
}

export function createGuestOfferService(deps: GuestOfferDeps): GuestOfferService {
  const failed: Failed = (step, err) => {
    // A code only: a database error can quote what the visitor said.
    deps.logger.warn(
      { event: 'start.offer_failed', step, error: errorClassOf(err) },
      'offer failed',
    );
  };
  const guarded = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (err) {
      startClaims.add(1, { outcome: err instanceof AppError ? 'refused' : 'failed' });
      if (err instanceof AppError) throw err;
      failed('claim', err);
      throw new AppError('unavailable', 'Service unavailable');
    }
  };

  return {
    ...createBinding(deps, (err) => {
      failed('bind', err);
    }),

    get: (caller) => guarded(() => readOffer(deps, caller)),

    claim: (caller, input, forget) =>
      guarded(async () => {
        const guest = await offered(deps, caller);
        if (guest !== null && !safeEqual(input.seen, seenMark(guest)))
          throw startConflict('offer_changed');
        const profileId = guest && (await claimRow(deps, caller, guest, input));
        startClaims.add(1, { outcome: profileId === null ? 'nothing' : 'claimed' });
        if (guest === null || profileId === null) return { is: 'nothing' as const };
        await forgetOffer(deps, caller, guest, failed);
        forget();
        return { is: 'claimed' as const, profileId };
      }),

    discard: (caller, forget) =>
      guarded(async () => {
        const guest = await offered(deps, caller);
        if (guest === null) return NO_OFFER;
        await forgetOffer(deps, caller, guest, failed);
        forget();
        startClaims.add(1, { outcome: 'discarded' });
        await deps.data
          .withUserTx(caller.userId, (tx) => discarded(tx, caller))
          .catch((err: unknown) => {
            failed('audit', err);
          });
        return NO_OFFER;
      }),
  };
}
