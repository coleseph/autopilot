/**
 * Challenge detectors (doc 04 section 6, CLAUDE.md, ADR-0034): reCAPTCHA, hCaptcha, Turnstile,
 * an email or one-time code prompt, and a login wall. Pure over a DomSnapshot.
 *
 * Every hit carries a class (T-954):
 * - `passive`: a known vendor's check that asks nothing of a person. Its only traces are a
 *   script badge, hidden frames and a hidden response field.
 * - `interactive`: anything a person would have to do or that we cannot classify: a visible
 *   widget, checkbox or puzzle frame, an emailed code, a login wall, or an unknown vendor.
 *
 * Anything uncertain is `interactive`. A false `interactive` costs one manual review; a false
 * `passive` could let automation go on while a person was being asked something.
 *
 * Nothing here reads, sets, waits on or replays a check's token: the response field counts only
 * by its name and whether it is shown, and the snapshot never reads its value.
 */
import type { DomSnapshot, SnapshotFrame } from './snapshot.js';

export type ChallengeKind =
  'recaptcha' | 'hcaptcha' | 'turnstile' | 'captcha' | 'email_code' | 'login_wall';

export type ChallengeClass = 'passive' | 'interactive';

export interface Challenge {
  readonly kind: ChallengeKind;
  readonly class: ChallengeClass;
  /** What decided the class, for traces (a marker name, never page values). */
  readonly evidence: string;
}

/** The three vendors whose invisible mode we can recognise. Others are always interactive. */
type KnownVendor = 'recaptcha' | 'hcaptcha' | 'turnstile';
const KNOWN: ReadonlySet<ChallengeKind> = new Set<ChallengeKind>([
  'recaptcha',
  'hcaptcha',
  'turnstile',
]);

// First match wins, so a reCAPTCHA frame is not also counted as an unknown `captcha`.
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

/** Response field names; matched by name only (T-954: never read or written). */
const RESPONSE_FIELDS: readonly [KnownVendor, RegExp][] = [
  ['recaptcha', /^g-recaptcha-response/i],
  ['hcaptcha', /^h-captcha-response/i],
  ['turnstile', /^cf-turnstile-response/i],
];

/**
 * Markers that only exist around a check nobody is asked to do: reCAPTCHA's corner badge (v3 and
 * invisible v2) and its parts. A frame inside the badge is the badge itself.
 */
const BADGE_MARKERS: Readonly<Record<KnownVendor, RegExp | null>> = {
  recaptcha: /^grecaptcha-(badge|logo|error)$/i,
  hcaptcha: null,
  turnstile: null,
};

/**
 * Markers that a vendor puts on both its invisible and its visible widget: they say a check is
 * there, not which kind. Alone they leave the class uncertain, so interactive.
 */
const CONTAINER_MARKERS: Readonly<Record<KnownVendor, RegExp>> = {
  recaptcha: /^g-recaptcha(-response)?$/i,
  hcaptcha: /^h-captcha(-response)?$/i,
  turnstile: /^cf-turnstile(-response)?$/i,
};

const CODE_NAME =
  /(security|verification|verify|confirmation|one[-_ ]?time|access|email)[-_ ]?(code|pin)|\botp\b|passcode/i;
const CODE_HEADING =
  /verify (your )?email|enter (the )?(security |verification )?code|check your (email|inbox)/i;
const LOGIN_HEADING_START = /^(?:sign|log) ?in\b/i;
const LOGIN_HEADING_ANY = /(?:sign|log) in to (?:continue|apply)/i;

/** One piece of evidence: `null` class means it shows a check is there but not which kind. */
interface Signal {
  readonly kind: ChallengeKind;
  readonly class: ChallengeClass | null;
  readonly evidence: string;
}

function firstKind(rules: readonly [ChallengeKind, RegExp][], hay: string): ChallengeKind | null {
  for (const [kind, re] of rules) if (re.test(hay)) return kind;
  return null;
}

function frameSignal(kind: ChallengeKind, f: SnapshotFrame): Signal {
  if (!KNOWN.has(kind)) return { kind, class: 'interactive', evidence: `iframe:${kind}` };
  if (!f.visible) return { kind, class: 'passive', evidence: `iframe-hidden:${kind}` };
  const badge = BADGE_MARKERS[kind as KnownVendor];
  if (badge !== null && (f.within ?? []).some((t) => badge.test(t)))
    return { kind, class: 'passive', evidence: `iframe-badge:${kind}` };
  return { kind, class: 'interactive', evidence: `iframe-visible:${kind}` };
}

function markerSignal(kind: ChallengeKind, marker: string): Signal {
  const evidence = `marker:${marker.slice(0, 40)}`;
  if (!KNOWN.has(kind)) return { kind, class: 'interactive', evidence };
  const vendor = kind as KnownVendor;
  if (BADGE_MARKERS[vendor]?.test(marker) === true) return { kind, class: 'passive', evidence };
  if (CONTAINER_MARKERS[vendor].test(marker)) return { kind, class: null, evidence };
  // A vendor marker we do not know (a puzzle, a checkbox, a challenge page): uncertain.
  return { kind, class: 'interactive', evidence };
}

function signals(snap: DomSnapshot): Signal[] {
  const out: Signal[] = [];
  for (const f of snap.frames) {
    const kind = firstKind(FRAME_RULES, `${f.src} ${f.title}`);
    if (kind !== null) out.push(frameSignal(kind, f));
  }
  for (const m of snap.challengeMarkers) {
    const kind = firstKind(MARKER_RULES, m);
    if (kind !== null) out.push(markerSignal(kind, m));
  }
  for (const c of snap.controls) {
    const name = `${c.name} ${c.id}`;
    for (const [kind, re] of RESPONSE_FIELDS) {
      if (re.test(c.name) || re.test(c.id))
        out.push({
          kind,
          // A response field a person can see is not part of an invisible check.
          class: c.visible ? 'interactive' : 'passive',
          evidence: `field:${kind}`,
        });
    }
    if (c.type === 'password' && c.visible)
      out.push({ kind: 'login_wall', class: 'interactive', evidence: 'field:password' });
    if (
      c.autocomplete === 'one-time-code' ||
      (c.visible && c.tag === 'input' && CODE_NAME.test(name))
    )
      out.push({ kind: 'email_code', class: 'interactive', evidence: 'field:code' });
  }
  for (const h of snap.headings) {
    if (CODE_HEADING.test(h))
      out.push({ kind: 'email_code', class: 'interactive', evidence: 'heading:code' });
    if (LOGIN_HEADING_START.test(h) || LOGIN_HEADING_ANY.test(h))
      out.push({ kind: 'login_wall', class: 'interactive', evidence: 'heading:login' });
  }
  return out;
}

/**
 * One Challenge per kind, in the order kinds were first seen. A kind is passive only when at least
 * one signal says passive and none says interactive; container markers alone leave it interactive.
 */
export function detectChallenges(snap: DomSnapshot): Challenge[] {
  const byKind = new Map<ChallengeKind, Signal[]>();
  for (const s of signals(snap)) {
    const list = byKind.get(s.kind);
    if (list) list.push(s);
    else byKind.set(s.kind, [s]);
  }
  const out: Challenge[] = [];
  for (const [kind, list] of byKind) {
    const hard = list.find((s) => s.class === 'interactive');
    const soft = list.find((s) => s.class === 'passive');
    if (hard) out.push({ kind, class: 'interactive', evidence: hard.evidence });
    else if (soft) out.push({ kind, class: 'passive', evidence: soft.evidence });
    else out.push({ kind, class: 'interactive', evidence: list[0]?.evidence ?? kind });
  }
  return out;
}

/** The most demanding class on the page, or null when there is no check. */
export function challengeClassOf(challenges: readonly Challenge[]): ChallengeClass | null {
  if (challenges.length === 0) return null;
  return challenges.every((c) => c.class === 'passive') ? 'passive' : 'interactive';
}

/**
 * The checks that stop a run. While passive checks are closed (the default, and in the runner until the
 * system's T-959 switch is on) that is every check, exactly as before T-954. When they are open,
 * only interactive ones stop it; passive ones are left alone, never touched or waited on.
 */
export function stoppingChallenges(
  challenges: readonly Challenge[],
  passiveChecksOpen = false,
): Challenge[] {
  return passiveChecksOpen ? challenges.filter((c) => c.class !== 'passive') : [...challenges];
}
