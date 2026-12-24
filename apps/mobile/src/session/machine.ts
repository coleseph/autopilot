/**
 * The account states the app sees (T-910 section 3), as a pure reducer. `session.ts` runs the
 * effects and feeds their outcomes back as events; an event that does not fit the current state is
 * ignored, so a late answer (a sign-in that ends after a sign-out, say) cannot resurrect a session.
 */

export type SignedOutNotice = 'revoked' | 'expired' | 'reinstalled' | 'signed_out';

export type SessionView =
  | { readonly state: 'starting' }
  | { readonly state: 'signed_out'; readonly notice?: SignedOutNotice }
  | { readonly state: 'signing_in' }
  /** `userId` is null after an offline cold start, until auth.me answers. */
  | { readonly state: 'signed_in'; readonly userId: string | null }
  | { readonly state: 'link_pending' };

export type SessionEvent =
  /** Cold start found no token. */
  | { readonly type: 'empty' }
  /** Every token was wiped; `notice` says why. */
  | { readonly type: 'wiped'; readonly notice: SignedOutNotice }
  | { readonly type: 'sign_in' }
  /** The browser was cancelled, the return link was wrong, or the exchange failed. */
  | { readonly type: 'sign_in_failed' }
  | { readonly type: 'me'; readonly userId: string; readonly linkPending: boolean }
  /** A token is held but the API could not be reached: stay signed in and retry on use. */
  | { readonly type: 'offline' };

export const STARTING: SessionView = { state: 'starting' };

const holdsToken = (s: SessionView): boolean =>
  s.state === 'starting' ||
  s.state === 'signing_in' ||
  s.state === 'signed_in' ||
  s.state === 'link_pending';

export function next(state: SessionView, event: SessionEvent): SessionView {
  switch (event.type) {
    case 'empty':
      return state.state === 'starting' ? { state: 'signed_out' } : state;
    case 'wiped':
      return { state: 'signed_out', notice: event.notice };
    case 'sign_in':
      return state.state === 'signed_out' ? { state: 'signing_in' } : state;
    case 'sign_in_failed':
      return state.state === 'signing_in' ? { state: 'signed_out' } : state;
    case 'me':
      if (!holdsToken(state)) return state;
      return event.linkPending
        ? { state: 'link_pending' }
        : { state: 'signed_in', userId: event.userId };
    case 'offline':
      if (state.state === 'starting') return { state: 'signed_in', userId: null };
      return state;
  }
}
