import { describe, expect, it } from 'vitest';
import { control, snapshot } from '../test-helpers.js';
import { detectChallenges } from './challenges.js';

const kinds = (s: Parameters<typeof detectChallenges>[0]) => detectChallenges(s).map((c) => c.kind);

describe('challenge detectors', () => {
  it('finds nothing on a plain form', () => {
    expect(
      kinds(
        snapshot({ controls: [control({ name: 'first_name' })], headings: ['Apply for this job'] }),
      ),
    ).toEqual([]);
  });

  it.each([
    [
      {
        frames: [{ src: 'https://www.google.com/recaptcha/api2/anchor', title: '', visible: true }],
      },
      'recaptcha',
    ],
    [
      {
        frames: [
          {
            src: 'about:blank',
            title: 'recaptcha challenge expires in two minutes',
            visible: true,
          },
        ],
      },
      'recaptcha',
    ],
    [{ challengeMarkers: ['grecaptcha-badge'] }, 'recaptcha'],
    [{ challengeMarkers: ['h-captcha'] }, 'hcaptcha'],
    [
      { frames: [{ src: 'https://newassets.hcaptcha.com/captcha/v1', title: '', visible: false }] },
      'hcaptcha',
    ],
    [
      {
        frames: [
          {
            src: 'https://challenges.cloudflare.com/cdn-cgi/challenge-platform',
            title: '',
            visible: true,
          },
        ],
      },
      'turnstile',
    ],
    [{ challengeMarkers: ['cf-turnstile'] }, 'turnstile'],
    [{ challengeMarkers: ['arkose-captcha'] }, 'captcha'],
    [
      { controls: [control({ name: 'g-recaptcha-response', type: 'textarea', visible: false })] },
      'recaptcha',
    ],
    [
      { controls: [control({ name: 'security_code', autocomplete: 'one-time-code' })] },
      'email_code',
    ],
    [{ controls: [control({ name: 'verification_code' })] }, 'email_code'],
    [{ headings: ['Verify your email address'] }, 'email_code'],
    [{ controls: [control({ name: 'password', type: 'password' })] }, 'login_wall'],
    [{ headings: ['Sign in to continue'] }, 'login_wall'],
  ])('%o -> %s', (over, kind) => {
    expect(kinds(snapshot(over))).toContain(kind);
  });

  it('does not treat a hidden password field as a login wall', () => {
    expect(
      kinds(snapshot({ controls: [control({ name: 'pw', type: 'password', visible: false })] })),
    ).toEqual([]);
  });
});
