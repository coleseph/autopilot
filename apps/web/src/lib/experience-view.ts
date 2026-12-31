/**
 * Wording and view models for the Experience bank (T-721) live in
 * `@autopilot/app-client/experience` (T-905). What stays here is web-only: a redirect carries the
 * form's field issues as `?fe=title.too_small`, which a phone has no use for.
 */
import type { FieldIssue } from '@autopilot/contracts';
import { issueText } from '@autopilot/app-client/profiles';

export {
  EXPERIENCE_FAILURE,
  EVIDENCE_IDEAS,
  EXPERIENCE_NOTICE,
  KIND_TEXT,
  dateFromInput,
  dateRange,
  experienceFailure,
  factBadges,
  monthValue,
  toReview,
  type FactBadge,
} from '@autopilot/app-client/experience';

const FIELDS = ['title', 'start', 'end', 'text'] as const;

/** `?fe=title.too_small`: the redirect carries field names and issue codes, never messages. */
export function encodeIssues(issues: readonly FieldIssue[]): string {
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const i of issues) {
    const field = i.path.replace(/^body\./, '').split(/[.[]/)[0] ?? '';
    const code = /^[a-z_]{1,30}$/.test(i.code) ? i.code : 'invalid';
    if ((FIELDS as readonly string[]).includes(field) && !seen.has(field)) {
      seen.add(field);
      parts.push(`${field}.${code}`);
    }
  }
  return parts.join(',');
}

export function decodeIssues(raw: string | undefined): Record<string, string> {
  if (raw === undefined || raw.length > 200) return {};
  const out: Record<string, string> = {};
  for (const part of raw.split(',')) {
    const [field, code] = part.split('.');
    if (
      field !== undefined &&
      code !== undefined &&
      (FIELDS as readonly string[]).includes(field)
    ) {
      out[field] = issueText(code);
    }
  }
  return out;
}
