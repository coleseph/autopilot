import type { ClaimAnswer, ClaimInput, GuestOfferAnswer } from '@autopilot/contracts';
import type { ProfileCtx } from '../profiles/types';

/** The person asking: their session and the start cookie that came with the request. */
export interface OfferCaller extends ProfileCtx {
  readonly token: string | null;
}

export interface OfferBinding {
  /** At the start of a sign-in: a mark for the signed state that names the visitor and says nothing. */
  mark(token: string | null): Promise<string | null>;
  /** At its end: true when the same visitor is still there and is now offered to this session. */
  bind(input: {
    readonly token: string | null;
    readonly mark: string | undefined;
    readonly sid: string;
  }): Promise<boolean>;
}

export interface GuestOfferService extends OfferBinding {
  get(caller: OfferCaller): Promise<GuestOfferAnswer>;
  /** `forget`: the visitor is gone, so the browser can drop the cookie. */
  claim(caller: OfferCaller, input: ClaimInput, forget: () => void): Promise<ClaimAnswer>;
  discard(caller: OfferCaller, forget: () => void): Promise<GuestOfferAnswer>;
}
