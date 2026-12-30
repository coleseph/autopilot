/**
 * T-954: every check is passive (nothing for a person to do) or interactive (a widget, puzzle,
 * code, login, or anything we cannot classify). Snapshots mirror what each vendor's invisible and
 * visible modes put in the main document; frames from other origins are opaque to us.
 */
import { describe, expect, it } from 'vitest';
import { control, snapshot } from '../test-helpers.js';
import type { DomSnapshot, SnapshotFrame } from './snapshot.js';
import {
  challengeClassOf,
  detectChallenges,
  stoppingChallenges,
  type Challenge,
  type ChallengeClass,
  type ChallengeKind,
} from './challenges.js';

const frame = (src: string, title: string, visible: boolean, within: string[] = []) =>
  ({ src, title, visible, within }) satisfies SnapshotFrame;
const hiddenField = (name: string) =>
  control({ name, id: name, tag: 'textarea', type: 'textarea', visible: false });

const RC_ANCHOR = 'https://www.google.com/recaptcha/api2/anchor';
const RC_BFRAME = 'https://www.google.com/recaptcha/api2/bframe';
const RC_CHALLENGE = 'recaptcha challenge expires in two minutes';
const HC_FRAME = 'https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html';
const CF_FRAME =
  'https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/if/ov2';

/** [name, snapshot parts, kind, class] */
const TABLE: [string, Partial<DomSnapshot>, ChallengeKind, ChallengeClass][] = [
  [
    'reCAPTCHA v3: corner badge, its frame and a hidden token field',
    {
      challengeMarkers: [
        'grecaptcha-badge',
        'grecaptcha-logo',
        'grecaptcha-error',
        'g-recaptcha-response',
      ],
      frames: [
        frame(RC_ANCHOR, 'reCAPTCHA', true, ['grecaptcha-logo', 'grecaptcha-badge']),
        frame(RC_BFRAME, RC_CHALLENGE, false),
      ],
      controls: [hiddenField('g-recaptcha-response')],
    },
    'recaptcha',
    'passive',
  ],
  [
    'reCAPTCHA invisible v2: badge with a hidden challenge frame waiting',
    {
      challengeMarkers: ['grecaptcha-badge', 'g-recaptcha'],
      frames: [frame(RC_BFRAME, RC_CHALLENGE, false)],
      controls: [hiddenField('g-recaptcha-response')],
    },
    'recaptcha',
    'passive',
  ],
  [
    'reCAPTCHA invisible v2 escalated: the challenge frame is shown',
    {
      challengeMarkers: ['grecaptcha-badge'],
      frames: [frame(RC_BFRAME, RC_CHALLENGE, true)],
      controls: [hiddenField('g-recaptcha-response')],
    },
    'recaptcha',
    'interactive',
  ],
  [
    'reCAPTCHA v2 checkbox: a visible anchor frame outside any badge',
    {
      challengeMarkers: ['g-recaptcha', 'g-recaptcha-response'],
      frames: [frame(RC_ANCHOR, 'reCAPTCHA', true, ['g-recaptcha'])],
      controls: [hiddenField('g-recaptcha-response')],
    },
    'recaptcha',
    'interactive',
  ],
  [
    'reCAPTCHA frame from an older snapshot without ancestor tokens',
    { frames: [{ src: RC_ANCHOR, title: 'reCAPTCHA', visible: true }] },
    'recaptcha',
    'interactive',
  ],
  [
    'reCAPTCHA container marker alone (widget not loaded yet)',
    { challengeMarkers: ['g-recaptcha'] },
    'recaptcha',
    'interactive',
  ],
  [
    'reCAPTCHA token field that a person can see',
    { controls: [control({ name: 'g-recaptcha-response', tag: 'textarea', type: 'textarea' })] },
    'recaptcha',
    'interactive',
  ],
  [
    'reCAPTCHA marker we do not know',
    { challengeMarkers: ['grecaptcha-badge', 'recaptcha-checkbox-border'] },
    'recaptcha',
    'interactive',
  ],
  [
    'hCaptcha invisible: hidden checkbox frame and hidden token fields',
    {
      challengeMarkers: ['h-captcha'],
      frames: [
        frame(HC_FRAME, 'Widget containing checkbox for hCaptcha security challenge', false, [
          'h-captcha',
        ]),
      ],
      controls: [hiddenField('h-captcha-response')],
    },
    'hcaptcha',
    'passive',
  ],
  [
    'hCaptcha visible checkbox widget',
    {
      challengeMarkers: ['h-captcha'],
      frames: [
        frame(HC_FRAME, 'Widget containing checkbox for hCaptcha security challenge', true, [
          'h-captcha',
        ]),
      ],
      controls: [hiddenField('h-captcha-response')],
    },
    'hcaptcha',
    'interactive',
  ],
  [
    'hCaptcha puzzle shown after an invisible start',
    {
      challengeMarkers: ['h-captcha'],
      frames: [
        frame(HC_FRAME, 'Widget containing checkbox for hCaptcha security challenge', false),
        frame(HC_FRAME, 'Main content of the hCaptcha challenge', true),
      ],
    },
    'hcaptcha',
    'interactive',
  ],
  [
    'Turnstile invisible: hidden frame and hidden token input',
    {
      challengeMarkers: ['cf-turnstile'],
      frames: [
        frame(CF_FRAME, 'Widget containing a Cloudflare security challenge', false, [
          'cf-turnstile',
        ]),
      ],
      controls: [control({ name: 'cf-turnstile-response', type: 'hidden', visible: false })],
    },
    'turnstile',
    'passive',
  ],
  [
    'Turnstile managed widget on the page',
    {
      challengeMarkers: ['cf-turnstile'],
      frames: [
        frame(CF_FRAME, 'Widget containing a Cloudflare security challenge', true, [
          'cf-turnstile',
        ]),
      ],
      controls: [control({ name: 'cf-turnstile-response', type: 'hidden', visible: false })],
    },
    'turnstile',
    'interactive',
  ],
  [
    'Cloudflare challenge page marker',
    { challengeMarkers: ['cf-challenge-running'] },
    'turnstile',
    'interactive',
  ],
  [
    'unknown vendor: Arkose frame, even hidden',
    { frames: [frame('https://client-api.arkoselabs.com/fc/gc/', '', false)] },
    'captcha',
    'interactive',
  ],
  [
    'unknown vendor: GeeTest marker',
    { challengeMarkers: ['geetest_captcha'] },
    'captcha',
    'interactive',
  ],
  [
    'unknown vendor: a generic captcha marker',
    { challengeMarkers: ['site-captcha'] },
    'captcha',
    'interactive',
  ],
  [
    'emailed code',
    { controls: [control({ name: 'security_code', autocomplete: 'one-time-code' })] },
    'email_code',
    'interactive',
  ],
  [
    'login wall',
    { controls: [control({ name: 'password', type: 'password' })] },
    'login_wall',
    'interactive',
  ],
];

const found = (over: Partial<DomSnapshot>) => detectChallenges(snapshot(over));

describe('T-954 AC 1: challenge classes per vendor fixture', () => {
  it.each(TABLE)('%s', (_name, over, kind, cls) => {
    const hit = found(over).find((c) => c.kind === kind);
    expect(hit, `${kind} detected`).toBeDefined();
    expect(hit?.class).toBe(cls);
  });

  it('a reCAPTCHA frame is not also counted as an unknown captcha', () => {
    const kinds = found({ frames: [frame(RC_BFRAME, RC_CHALLENGE, false)] }).map((c) => c.kind);
    expect(kinds).toEqual(['recaptcha']);
  });

  it('one interactive kind makes the page interactive', () => {
    const page = found({
      challengeMarkers: ['grecaptcha-badge'],
      controls: [hiddenField('g-recaptcha-response'), control({ name: 'pw', type: 'password' })],
    });
    expect(page.map((c) => [c.kind, c.class])).toEqual([
      ['recaptcha', 'passive'],
      ['login_wall', 'interactive'],
    ]);
    expect(challengeClassOf(page)).toBe('interactive');
  });

  it('evidence names a marker, never a value', () => {
    const page = found({
      challengeMarkers: ['grecaptcha-badge'],
      controls: [{ ...hiddenField('g-recaptcha-response'), empty: false }],
    });
    for (const c of page) expect(c.evidence).toMatch(/^(marker|field|iframe[-a-z]*):[\w-]+$/);
  });
});

describe('stoppingChallenges', () => {
  const passive: Challenge = {
    kind: 'recaptcha',
    class: 'passive',
    evidence: 'marker:grecaptcha-badge',
  };
  const hard: Challenge = { kind: 'email_code', class: 'interactive', evidence: 'field:code' };

  it('T-954 AC 2: closed (the default) every check stops the run, as before', () => {
    expect(stoppingChallenges([passive])).toEqual([passive]);
    expect(stoppingChallenges([passive, hard], false)).toEqual([passive, hard]);
  });

  it('open, only interactive checks stop the run', () => {
    expect(stoppingChallenges([passive], true)).toEqual([]);
    expect(stoppingChallenges([passive, hard], true)).toEqual([hard]);
  });

  it('challengeClassOf: null without checks, passive only when all are passive', () => {
    expect(challengeClassOf([])).toBeNull();
    expect(challengeClassOf([passive])).toBe('passive');
    expect(challengeClassOf([passive, hard])).toBe('interactive');
  });
});
