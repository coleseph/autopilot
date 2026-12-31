/** T-889 AC 3: which page after the person's submit counts as a challenge. */
import type { DomSnapshot } from '@autopilot/ats-core';
import { describe, expect, it } from 'vitest';
import { detectOutcome, type ContentSpec } from './run.js';

const spec = {
  isConfirmation: (s: DomSnapshot) => s.headings.includes('Thank you for applying.'),
  submitButton: () => '#submit_app',
} as unknown as ContentSpec;

type Frame = DomSnapshot['frames'][number];
type Control = DomSnapshot['controls'][number];

const page = (over: Partial<DomSnapshot> = {}): DomSnapshot =>
  ({
    url: 'https://boards.greenhouse.io/acme/jobs/1',
    title: 'Apply',
    controls: [],
    headings: [],
    buttons: [],
    frames: [],
    challengeMarkers: [],
    ...over,
  }) as DomSnapshot;
const control = (over: Partial<Control>): Control =>
  ({
    tag: 'input',
    type: 'text',
    name: '',
    id: '',
    visible: true,
    invalid: false,
    empty: true,
    ...over,
  }) as Control;
const frame = (over: Partial<Frame>): Frame =>
  ({ src: 'about:blank', title: '', visible: true, ...over }) as Frame;

/** Each vendor's invisible check, as the snapshot shows it. */
const PASSIVE: [string, Partial<DomSnapshot>][] = [
  [
    'reCAPTCHA badge',
    {
      challengeMarkers: ['grecaptcha-badge'],
      frames: [frame({ title: 'reCAPTCHA', within: ['grecaptcha-logo', 'grecaptcha-badge'] })],
      controls: [control({ name: 'g-recaptcha-response', visible: false })],
    },
  ],
  [
    'hidden hCaptcha',
    { frames: [frame({ src: 'https://newassets.hcaptcha.com/x', visible: false })] },
  ],
  [
    'hidden Turnstile',
    { frames: [frame({ src: 'https://challenges.cloudflare.com/x', visible: false })] },
  ],
];
const STOPS: [string, Partial<DomSnapshot>][] = [
  [
    'a visible widget',
    { frames: [frame({ src: 'https://www.google.com/recaptcha/api2/anchor' })] },
  ],
  [
    'an unknown vendor',
    { frames: [frame({ src: 'https://client-api.arkoselabs.com/x', visible: false })] },
  ],
  ['an emailed code', { controls: [control({ name: 'security_code' })] }],
  ['a login wall', { controls: [control({ type: 'password' })] }],
];

describe('detectOutcome (T-889)', () => {
  it.each(PASSIVE)('T-889 AC 3: only a passive check (%s) is no challenge', (_name, parts) => {
    expect(detectOutcome(spec, page(parts))).toBe('none');
  });

  it.each(PASSIVE)(
    'T-889 AC 3: errors are reported beside a passive check (%s)',
    (_name, parts) => {
      const controls = [...(parts.controls ?? []), control({ name: 'email', invalid: true })];
      expect(detectOutcome(spec, page({ ...parts, controls }))).toBe('validation_errors');
    },
  );

  it.each(STOPS)(
    'T-889 AC 3: %s is still a challenge, also beside a passive one',
    (_name, parts) => {
      expect(detectOutcome(spec, page(parts))).toBe('challenge');
      const passive = PASSIVE[0]?.[1] ?? {};
      expect(
        detectOutcome(
          spec,
          page({
            frames: [...(passive.frames ?? []), ...(parts.frames ?? [])],
            challengeMarkers: passive.challengeMarkers ?? [],
            controls: [...(passive.controls ?? []), ...(parts.controls ?? [])],
          }),
        ),
      ).toBe('challenge');
    },
  );

  it('a confirmation wins over any check', () => {
    expect(detectOutcome(spec, page({ headings: ['Thank you for applying.'] }))).toBe(
      'confirmation',
    );
  });
});
