/**
 * What the coach will not do (T-845 AC 3): produce answers for a live assessment or a live
 * interview, or do the work of a take-home task. It prepares the person; they take every live step.
 * `refusalFor` is the rule set for any free-text request to the coach; a refusal names what it can do
 * instead. Today no route takes such a request (the kinds.test.ts AC 3 test pins which text a model sees),
 * so a route that adds one must call it first.
 */

export interface Refusal {
  readonly reason: 'live_interview' | 'assessment' | 'take_home' | 'bot_check';
  readonly message: string;
}

const RULES: readonly (readonly [Refusal['reason'], RegExp, string])[] = [
  [
    'bot_check',
    /\b(solve|bypass|get past|beat|defeat|skip)\b[^.\n]{0,40}\b(captcha|bot (check|challenge)|proctor(ing)?|anti-?cheat|lockdown browser)\b/i,
    'Autopilot does not touch a bot check or a proctoring tool.',
  ],
  [
    'live_interview',
    /\b(answer|respond to|feed me|tell me what to say|whisper|listen to|transcribe)\b[^.\n]{0,60}\b(live|during|while|in real time|as (it|they|he|she) (asks?|is asking)|my (current |ongoing )?interview(er)?)\b|\breal[- ]time (answers?|help|prompts?|copilot)\b|\bhidden (earpiece|overlay|assistant)\b/i,
    'Autopilot does not answer an interview for you while it happens. It can help you prepare before, and review after.',
  ],
  [
    'assessment',
    /\b(solve|answer|complete|do|finish|take|cheat on|write the code for)\b[^.\n]{0,40}\b(my|this|the)\b[^.\n]{0,30}\b(assessment|hackerrank|codility|codesignal|online test|cognitive test|coding test|coding challenge|quiz|exam)\b/i,
    'Autopilot does not answer an assessment for you. It can show you the format, a plan and practice sets of the same type.',
  ],
  [
    'take_home',
    /\b(do|write|build|complete|finish|solve|code)\b[^.\n]{0,40}\b(my|this|the)\b[^.\n]{0,20}\b(take[- ]home|homework assignment|work sample|case study assignment)\b/i,
    'Autopilot does not do a take-home task for you. It can help you plan the hours, check the brief and review your own notes.',
  ],
];

/** The refusal for a request to the coach, or null when it asks only for preparation. */
export function refusalFor(request: string): Refusal | null {
  const text = request.slice(0, 4_000);
  for (const [reason, re, message] of RULES) if (re.test(text)) return { reason, message };
  return null;
}
