/**
 * Where a provenance issue sits in the claim's text (T-708 AC 1): character offsets only, so the
 * response can point at the failing words without echoing them. The issue's `detail` (the offending
 * number, term or phrase) is searched for, ignoring case; when it is absent or not found, the span
 * is the whole claim.
 */
import type { ProvenanceIssue } from './types.js';

export interface IssueSpan {
  readonly start: number;
  readonly end: number;
}

export function issueSpan(text: string, issue: ProvenanceIssue): IssueSpan {
  const whole = { start: 0, end: text.length };
  // `too_long` carries a length, not text.
  const needle = issue.code === 'too_long' ? undefined : issue.detail?.trim();
  if (needle === undefined || needle === '') return whole;
  const at = text.toLowerCase().indexOf(needle.toLowerCase());
  return at < 0 ? whole : { start: at, end: at + needle.length };
}
