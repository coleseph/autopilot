/** Pure helpers for the practice screens (T-602 part 4). */
import { PRACTICE_TEXT_MAX, PRACTICE_TEXT_MIN_WORDS } from '@autopilot/contracts';
import type { FailureReason } from '../outcome.js';

export { PRACTICE_TEXT_MAX, PRACTICE_TEXT_MIN_WORDS };

export interface Span {
  readonly text: string;
  readonly quoted: boolean;
}

/**
 * Splits a transcript into plain and highlighted spans. A quote is highlighted only where the
 * transcript really contains it (the API verifies this too); overlapping quotes are merged and
 * nothing is ever added, so the spans always join back into the transcript.
 */
export function highlight(transcript: string, quotes: readonly string[]): Span[] {
  const ranges: [number, number][] = [];
  for (const q of quotes) {
    const needle = q.trim();
    if (needle === '') continue;
    const at = transcript.indexOf(needle);
    if (at >= 0) ranges.push([at, at + needle.length]);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  const spans: Span[] = [];
  let pos = 0;
  for (const [s, e] of merged) {
    if (s > pos) spans.push({ text: transcript.slice(pos, s), quoted: false });
    spans.push({ text: transcript.slice(s, e), quoted: true });
    pos = e;
  }
  if (pos < transcript.length) spans.push({ text: transcript.slice(pos), quoted: false });
  return spans;
}

export const wordCount = (text: string): number => text.split(/\s+/).filter((w) => w !== '').length;

export const DIMENSION_LABEL: Readonly<Record<string, string>> = {
  star: 'Situation, task, action, result',
  specificity: 'Specific detail',
  result: 'Measurable result',
  relevance: 'Fits the question',
  length: 'Length',
  pace: 'Pace',
  fillers: 'Filler words',
};

export const REASON_LABEL: Readonly<Record<string, string>> = {
  due: 'Due for review',
  new_pack: 'From your prep pack',
  common: 'Common question',
};

export const FAILURE: Readonly<Record<string, string>> = {
  stt_failed: 'We could not transcribe that recording. Try again, or type your answer.',
  too_short: 'That answer was too short to score.',
  too_long: 'That answer was too long to score.',
  no_speech: 'We did not hear any speech. Try again, or type your answer.',
  score_unavailable: 'Scoring is unavailable right now. Your answer was not lost; try again later.',
};

export const ERROR: Readonly<Record<FailureReason | 'short', string>> = {
  signed_out: 'Your session ended. Sign in again.',
  step_up_required: 'Confirm it is you first.',
  enroll_factor: 'Add a second sign-in method first.',
  limit_reached:
    'You have reached today’s practice limit or this month’s voice practice, or this question was already answered. Typing is still available.',
  invalid: 'Check your answer and try again.',
  not_found: 'That practice session was not found.',
  unavailable: 'Practice is unavailable right now. Try again later.',
  short: `Write at least ${String(PRACTICE_TEXT_MIN_WORDS)} words so the feedback has something to work with.`,
};

export const NOTICE: Readonly<Record<string, string>> = {
  deleted: 'Practice session deleted.',
  voice_on: 'Voice practice is on. You can switch it off at any time.',
  voice_off: 'Voice practice is off. Typing still works.',
};

/** The voice-practice words, one text for the website and the phone (T-928). */
export const VOICE_TEXT = {
  notOn:
    'Voice practice is not switched on yet. Typing works the same way and stays available afterwards.',
  offerHeading: 'Practice out loud',
  offer:
    'If you turn this on, you can speak your answer. Your recording is sent to Amazon Transcribe to turn it into text, then deleted. Recordings are deleted after transcription, within 24 hours; we keep only the text. The microphone is never opened until you press record, and you can type instead at any time.',
  onHeading: 'Voice practice is on',
  /** Phone only, until the recorder screen lands (T-928 part 3b): voice is allowed but answering is typed. */
  phoneTypedForNow: 'Open a question and press Answer out loud, or type it.',
  allow: 'Allow voice practice',
  switchOff: 'Switch voice practice off',
} as const;

export const voiceMinutesLeft = (secondsLeft: number): string => {
  const minutes = Math.floor(secondsLeft / 60);
  const left =
    minutes < 1
      ? 'less than a minute'
      : `about ${String(minutes)} ${minutes === 1 ? 'minute' : 'minutes'}`;
  return `You have ${left} of spoken practice left this month. Typing is always available.`;
};
