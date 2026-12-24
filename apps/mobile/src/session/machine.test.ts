/** T-910 part 2, test 1: every edge of the session state machine (design section 3). */
import { next, STARTING, type SessionEvent, type SessionView } from './machine';

const OUT: SessionView = { state: 'signed_out' };
const IN: SessionView = { state: 'signed_in', userId: 'u' };
const SIGNING: SessionView = { state: 'signing_in' };
const LINK: SessionView = { state: 'link_pending' };
const ALL = [STARTING, OUT, SIGNING, IN, LINK];

const me = (linkPending: boolean): SessionEvent => ({ type: 'me', userId: 'u', linkPending });

describe('T-910 session state machine', () => {
  it.each<[SessionView, SessionEvent, SessionView]>([
    [STARTING, { type: 'empty' }, OUT],
    [
      STARTING,
      { type: 'wiped', notice: 'reinstalled' },
      { state: 'signed_out', notice: 'reinstalled' },
    ],
    [STARTING, me(false), IN],
    [STARTING, me(true), LINK],
    [STARTING, { type: 'wiped', notice: 'revoked' }, { state: 'signed_out', notice: 'revoked' }],
    [STARTING, { type: 'offline' }, { state: 'signed_in', userId: null }],
    [OUT, { type: 'sign_in' }, SIGNING],
    [{ state: 'signed_out', notice: 'revoked' }, { type: 'sign_in' }, SIGNING],
    [SIGNING, me(false), IN],
    [SIGNING, me(true), LINK],
    [SIGNING, { type: 'sign_in_failed' }, OUT],
    [IN, { type: 'wiped', notice: 'signed_out' }, { state: 'signed_out', notice: 'signed_out' }],
    [IN, { type: 'wiped', notice: 'revoked' }, { state: 'signed_out', notice: 'revoked' }],
    [LINK, me(false), IN],
    [{ state: 'signed_in', userId: null }, me(false), IN],
  ])('%j + %j', (from, event, to) => {
    expect(next(from, event)).toEqual(to);
  });

  it('ignores events that do not fit, so a late answer cannot bring a session back', () => {
    expect(next(OUT, me(false))).toBe(OUT);
    expect(next(OUT, { type: 'offline' })).toBe(OUT);
    expect(next(OUT, { type: 'sign_in_failed' })).toBe(OUT);
    expect(next(IN, { type: 'sign_in' })).toBe(IN);
    expect(next(SIGNING, { type: 'sign_in' })).toBe(SIGNING);
    expect(next(IN, { type: 'empty' })).toBe(IN);
    expect(next(IN, { type: 'offline' })).toBe(IN);
  });

  it('a wipe always ends signed out, from any state', () => {
    for (const s of ALL)
      expect(next(s, { type: 'wiped', notice: 'revoked' }).state).toBe('signed_out');
  });
});
