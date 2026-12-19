/**
 * Challenge detectors (doc 04 section 6, CLAUDE.md): reCAPTCHA, hCaptcha, Turnstile, an email
 * or one-time code prompt, and a login wall. Pure over a DomSnapshot. Any hit means the run
 * stops and the application goes to needs-you; nothing ever interacts with a challenge.
 *
 * The detectors err towards firing: a false positive costs one manual review, a false negative
 * could mean automation touching a bot check.
 */
import type { DomSnapshot } from './snapshot.js';

export type ChallengeKind =
  'recaptcha' | 'hcaptcha' | 'turnstile' | 'captcha' | 'email_code' | 'login_wall';

export interface Challenge {
  readonly kind: ChallengeKind;
  /** What fired, for traces (a marker name, never page values). */
  readonly evidence: string;
}

const FRAME_RULES: readonly [ChallengeKind, RegExp][] = [
  ['recaptcha', /recaptcha|google\.com\/recaptcha|gstatic\.com\/recaptcha/i],
  ['hcaptcha', /hcaptcha/i],
  ['turnstile', /challenges\.cloudflare\.com|turnstile/i],
  ['captcha', /captcha|arkoselabs|funcaptcha|geetest/i],
];

const MARKER_RULES: readonly [ChallengeKind, RegExp][] = [
  ['recaptcha', /recaptcha/i],
  ['hcaptcha', /h-?captcha/i],
  ['turnstile', /turnstile|cf-challenge/i],
  ['captcha', /captcha/i],
];

const RESPONSE_FIELDS: readonly [ChallengeKind, RegExp][] = [
  ['recaptcha', /^g-recaptcha-response/i],
  ['hcaptcha', /^h-captcha-response/i],
  ['turnstile', /^cf-turnstile-response/i],
];

const CODE_NAME =
  /(security|verification|verify|confirmation|one[-_ ]?time|access|email)[-_ ]?(code|pin)|\botp\b|passcode/i;
const CODE_HEADING =
  /verify (your )?email|enter (the )?(security |verification )?code|check your (email|inbox)/i;
const LOGIN_HEADING_START = /^(?:sign|log) ?in\b/i;
const LOGIN_HEADING_ANY = /(?:sign|log) in to (?:continue|apply)/i;

export function detectChallenges(snap: DomSnapshot): Challenge[] {
  const out: Challenge[] = [];
  const add = (kind: ChallengeKind, evidence: string) => {
    if (!out.some((c) => c.kind === kind)) out.push({ kind, evidence });
  };
  for (const f of snap.frames) {
    const hay = `${f.src} ${f.title}`;
    for (const [kind, re] of FRAME_RULES) if (re.test(hay)) add(kind, `iframe:${kind}`);
  }
  for (const m of snap.challengeMarkers) {
    for (const [kind, re] of MARKER_RULES) {
      if (re.test(m)) {
        add(kind, `marker:${m.slice(0, 40)}`);
        break;
      }
    }
  }
  for (const c of snap.controls) {
    const name = `${c.name} ${c.id}`;
    for (const [kind, re] of RESPONSE_FIELDS)
      if (re.test(c.name) || re.test(c.id)) add(kind, `field:${kind}`);
    if (c.type === 'password' && c.visible) add('login_wall', 'field:password');
    if (
      c.autocomplete === 'one-time-code' ||
      (c.visible && c.tag === 'input' && CODE_NAME.test(name))
    )
      add('email_code', 'field:code');
  }
  for (const h of snap.headings) {
    if (CODE_HEADING.test(h)) add('email_code', 'heading:code');
    if (LOGIN_HEADING_START.test(h) || LOGIN_HEADING_ANY.test(h))
      add('login_wall', 'heading:login');
  }
  return out;
}
