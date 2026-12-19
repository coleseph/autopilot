/**
 * Deterministic cues (T-502). Every pattern runs on `normalizeForRules` text. Patterns are kept
 * specific: a rule that decides a category must be right whenever it fires (precision 1.0 on the
 * labelled set), and the broad PROTECTED cues only ever stop mail from being hidden.
 */
import { REJECTION_PHRASES } from '../filters/lexicons.js';
import { ASSESSMENT_HOSTS, SCHEDULING_HOSTS, hostMatches, type LinkRef } from './domains.js';

const any = (text: string, res: readonly RegExp[]): string | null => {
  for (const re of res) if (re.test(text)) return re.source;
  return null;
};

export const VERIFICATION: readonly RegExp[] = [
  /\b(verification|security|one[- ]time|login|log-in|sign[- ]in|confirmation|access|passcode|authentication) code\b/,
  /\byour (one[- ]time )?(code|passcode|pin) is\b/,
  /\b(enter|use) (this|the following) code\b/,
  /\b(verify|confirm) your (email|e-mail|email address|address|account|identity)\b/,
  /\b(reset|change) your password\b/,
  /\bpassword reset\b/,
  /\b(magic|sign[- ]in|login|log-in) link\b/,
  /\b(otp|2fa|mfa)\b/,
];

export const STRONG_ASSESSMENT: readonly RegExp[] = [
  /\b(online|coding|technical|skills?|cognitive|personality|pre-employment|video) (assessment|test|challenge|exercise|evaluation)\b/,
  /\btake[- ]home (assignment|exercise|project|challenge|test|task)?\b/,
  /\b(complete|start|finish|take) (the|your|this|our|a|an) (assessment|exercise|challenge|test|assignment|questionnaire)\b/,
  /\bhomework (assignment|exercise)\b/,
  /\b(assessment|challenge|exercise|assignment) (link|invitation|invite|deadline)\b/,
  /\binvited (you )?to (complete|take) (an? )?(assessment|test|challenge)\b/,
];

export const STRONG_INTERVIEW: readonly RegExp[] = [
  /\b(schedule|book|set up|arrange|coordinate) (an?|your|the|some|a few)? ?(interview|phone screen|technical screen|call|chat|conversation|meeting|time)\b/,
  /\b(like|love|want|excited|happy|pleased) to (invite you to )?(interview|speak|chat|talk|meet|connect) (with )?you\b/,
  /\binvite you (to|for) (an? )?(interview|onsite|on-site|phone screen|call|conversation|chat|virtual)\b/,
  /\b(your|share your|send (us|me) your|provide your|let (us|me) know your) availability\b/,
  /\b(phone|technical|recruiter|hiring manager|initial|first|final|onsite|on-site|virtual|panel|next) (screen|interview|round)s?\b/,
  /\binterview (invitation|invite|request|confirmation|confirmed|scheduled|rescheduled|reminder|details|availability)\b/,
  /\b(times?|slots?) that work(s)? for you\b/,
  /\bwhen are you (free|available)\b/,
  /\b(do|would) you have (\d+|a few|some|twenty|thirty|fifteen) minutes\b/,
  /\bcalendar invit(e|ation)\b/,
];

/** Phrases about interviews that already happened; removed before the PROTECTED scan. */
const PAST_INTERVIEW: readonly RegExp[] = [
  /\b(for|after) (taking the time to |your time to )?(interview(ing)?|speaking|meeting|chatting) with (us|our team|the team|me)\b/g,
  /\b(after|during|in|from|following) (your|the|our|recent|all)( [a-z-]+){0,3} (interviews?|conversations?|discussions?|rounds?|screens?)\b/g,
  /\b(you|we) (recently )?(interviewed|spoke|met)\b/g,
  /\bthroughout the interview process\b/g,
  /\bthank you for (your )?(interest|time|application)\b/g,
];

/** Any of these stops mail from being classified rejection or auto-ack by a model. */
export const PROTECTED: readonly RegExp[] = [
  ...STRONG_ASSESSMENT,
  ...STRONG_INTERVIEW,
  /\binterview/,
  /\bassessment\b/,
  /\b(availability|available)\b/,
  /\bschedul/,
  /\bnext steps?\b/,
  /\bnext round\b/,
  /\b(move|moving|advance|advancing) you (forward|to the next|ahead)\b/,
  /\bto the next (round|stage|step)\b/,
  /\b(offer letter|pleased to offer|extend (you )?an offer|job offer|offer of employment)\b/,
  /\bcongratulations\b/,
  /\b(find|grab|pick|book) (a )?(time|slot)\b/,
  /\b(talk|chat|speak|connect|meet)\b[^.?!]{0,40}\b(today|tomorrow|this week|next week|monday|tuesday|wednesday|thursday|friday)\b/,
  /\b(call|chat|talk|speak|meet|connect) (with|to) (you|me|us|our|the)\b/,
  /\b(zoom|google meet|microsoft teams|teams meeting|webex)\b/,
  /\bplease (complete|reply|respond|confirm|sign|upload|submit|provide|fill)\b/,
  /\b(deadline|due by|within \d+ (days|hours))\b/,
  /\b(background check|reference check|references)\b/,
  /\bonsite|on-site\b/,
];

const EXTRA_REJECTION: readonly string[] = [
  'not to move forward with your application',
  'decided to pursue other candidates',
  'decided to go with another candidate',
  'move forward with candidates whose',
  'move forward with other applicants',
  'have filled the position',
  'the role has been filled',
  'not able to offer you',
  'unable to offer you',
  'will not be offering you',
  'we are unable to move forward',
];

export const AUTO_ACK: readonly RegExp[] = [
  /\bthanks? (you )?for (applying|your application)\b/,
  /\b(we('ve| have)|we've) (successfully )?received your (application|resume|submission)\b/,
  /\byour application (to|for) .{1,80} has been (received|submitted)\b/,
  /\bapplication (received|submitted|confirmation)\b/,
];

export interface Cues {
  readonly verification: string | null;
  readonly assessment: string | null;
  readonly interview: string | null;
  readonly protected: string | null;
  readonly rejection: string | null;
  readonly autoAck: string | null;
}

export function findCues(text: string, links: readonly LinkRef[]): Cues {
  const schedLink = links.find(
    (l) =>
      hostMatches(l.host, SCHEDULING_HOSTS) ||
      (hostMatches(l.host, ['greenhouse.io']) && l.path.includes('schedul')),
  );
  const assessLink = links.find((l) => hostMatches(l.host, ASSESSMENT_HOSTS));
  let forward = text;
  for (const re of PAST_INTERVIEW) forward = forward.replace(re, ' ');
  const assessment = assessLink ? `link:${assessLink.host}` : any(text, STRONG_ASSESSMENT);
  const interview = schedLink ? `link:${schedLink.host}` : any(forward, STRONG_INTERVIEW);
  const rejection =
    [...REJECTION_PHRASES, ...EXTRA_REJECTION].find((p) => text.includes(p)) ?? null;
  return {
    verification: any(text, VERIFICATION),
    assessment,
    interview,
    protected: assessment ?? interview ?? any(forward, PROTECTED),
    rejection,
    autoAck: any(text, AUTO_ACK),
  };
}
