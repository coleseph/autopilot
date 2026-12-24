/** classifyEmail: keyword rules over the subject and body, strongest signal first. */
import type { ClassifyEmailOutput } from '@autopilot/llm-gateway';
import { str, type Input } from './util.js';

const RULES: readonly (readonly [ClassifyEmailOutput['category'], RegExp])[] = [
  ['verification_code', /\b(verification code|security code|one-time code|confirm your email)\b/i],
  ['rejection', /\b(unfortunately|not moving forward|other candidates|will not be proceeding)\b/i],
  ['assessment_action', /\b(assessment|coding challenge|take-home|hackerrank|codility)\b/i],
  ['interview_scheduling', /\b(schedule|interview|availability|time to chat)\b/i],
  ['auto_ack', /\b(received your application|thank you for applying|application received)\b/i],
  ['recruiter_outreach', /\b(opportunity|recruiter|your background|reaching out)\b/i],
];

export function classifyEmail(input: Input): ClassifyEmailOutput {
  const body = `${str(input, 'subject')}\n${str(input, 'body')}`;
  const hit = RULES.find(([, re]) => re.test(body));
  return hit === undefined
    ? { category: 'other', confidence: 0.5 }
    : { category: hit[0], confidence: input['senderAuthenticated'] === true ? 0.95 : 0.7 };
}
