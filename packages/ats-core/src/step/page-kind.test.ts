import { describe, expect, it } from 'vitest';
import { control, snapshot } from '../test-helpers.js';
import { isAccountPage, pageKindOf } from './page-kind.js';

const spec = { pageKind: () => 'form_step' as const };

describe('account pages get nothing (T-754 AC 5)', () => {
  it.each([
    ['a password field', control({ name: 'pw', type: 'password' })],
    ['a hidden password field', control({ name: 'pw', type: 'password', visible: false })],
    ['a one-time code', control({ name: 'code', autocomplete: 'one-time-code' })],
    ['a new password', control({ name: 'x', autocomplete: 'section-a new-password' })],
    ['a username', control({ name: 'x', autocomplete: 'username' })],
    ['a field named otp', control({ name: 'otp' })],
    ['a field named verification_code', control({ name: 'verification_code' })],
    ['a field labelled as a code', control({ name: 'x', label: 'Enter the code we sent you' })],
    ['a sign-in field by id', control({ name: 'x', id: 'signin-email' })],
  ])('%s makes the page an account page, before the adapter is asked', (_what, c) => {
    const snap = snapshot({ controls: [control({ name: 'first_name' }), c] });
    expect(isAccountPage(snap)).toBe(true);
    expect(pageKindOf(snap, spec)).toBe('account');
  });

  it('an ordinary form step is not an account page', () => {
    const snap = snapshot({
      controls: [control({ name: 'first_name' }), control({ name: 'email', type: 'email' })],
    });
    expect(isAccountPage(snap)).toBe(false);
    expect(pageKindOf(snap, spec)).toBe('form_step');
  });

  it('a visible check is a check; a passive one is not', () => {
    const visible = snapshot({ challengeMarkers: ['g-recaptcha'] });
    expect(pageKindOf(visible, spec)).toBe('check');
    const passive = snapshot({ challengeMarkers: ['grecaptcha-badge'] });
    expect(pageKindOf(passive, spec)).toBe('form_step');
  });

  it('a page the adapter does not recognise, or an adapter that throws, is unknown', () => {
    expect(pageKindOf(snapshot(), { pageKind: () => null })).toBe('unknown');
    expect(
      pageKindOf(snapshot(), {
        pageKind: () => {
          throw new Error('boom');
        },
      }),
    ).toBe('unknown');
  });

  it('the confirmation comes only from the adapter', () => {
    expect(pageKindOf(snapshot(), { pageKind: () => 'confirmation' })).toBe('confirmation');
  });
});
