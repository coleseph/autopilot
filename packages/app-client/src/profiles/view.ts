/**
 * View models for the Profiles screens (T-721). Pure: API data in, fixed plain-language strings out.
 * Nothing here shows an API message or a field value the user did not type; a failed field gets a
 * sentence chosen from its issue code, shown next to the field.
 */
import type { FieldIssue, Profile } from '@autopilot/contracts';

export const AUTONOMY_TEXT: Readonly<Record<string, string>> = {
  manual: 'Manual: Autopilot prepares each application and you send it.',
  one_tap: 'One-tap: you approve each application with one tap.',
  auto: 'Auto: Autopilot applies on its own within your limits.',
};

export interface ProfileCard {
  readonly id: string;
  readonly name: string;
  readonly isDefault: boolean;
  readonly archived: boolean;
  readonly autonomy: string;
  readonly caps: string;
  readonly titles: string;
  readonly resumes: string;
}

const plural = (n: number, one: string, many: string) => `${String(n)} ${n === 1 ? one : many}`;

export function profileCard(p: Profile): ProfileCard {
  const autonomy =
    p.autonomy === null
      ? 'Uses your account setting for how applications are sent.'
      : (AUTONOMY_TEXT[p.autonomy] ?? 'Uses your account setting for how applications are sent.');
  const caps =
    p.dailyCap === null && p.weeklyCap === null
      ? 'Uses your account limits.'
      : `Up to ${p.dailyCap === null ? 'your account limit' : String(p.dailyCap)} a day and ${
          p.weeklyCap === null ? 'your account limit' : String(p.weeklyCap)
        } a week.`;
  return {
    id: p.id,
    name: p.name,
    isDefault: p.isDefault,
    archived: p.archivedAt !== null,
    autonomy,
    caps,
    titles:
      p.titles.length === 0
        ? 'No target titles yet.'
        : plural(p.titles.length, 'target title', 'target titles'),
    resumes:
      p.resumeVariants.length === 0
        ? 'No resume yet.'
        : plural(p.resumeVariants.length, 'resume', 'resumes'),
  };
}

/** Default profile first, then newest first; archived last. */
export function sortProfiles(items: readonly Profile[]): Profile[] {
  const rank = (p: Profile) => (p.archivedAt !== null ? 2 : p.isDefault ? 0 : 1);
  return [...items].sort(
    (a, b) =>
      rank(a) - rank(b) || (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0),
  );
}

/** Sentences for the API's issue codes, shown beside the field. Unknown codes get the last one. */
const ISSUE_TEXT: Readonly<Record<string, string>> = {
  too_small: 'This is too short or too small.',
  too_big: 'This is too long or too large.',
  invalid_type: 'Enter a valid value.',
  invalid_format: 'Check the format of this value.',
  invalid_value: 'Choose one of the options.',
  unrecognized_keys: 'This field is not accepted.',
  required: 'This is required.',
};
const GENERIC_ISSUE = 'Check this value and try again.';

export const issueText = (code: string): string =>
  Object.hasOwn(ISSUE_TEXT, code) ? (ISSUE_TEXT[code] ?? GENERIC_ISSUE) : GENERIC_ISSUE;

/** The first message per field, keyed by the field's top-level name (`dailyCap`, not `body.dailyCap`). */
export function fieldErrors(issues: readonly FieldIssue[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const i of issues) {
    const field = i.path.replace(/^body\./, '').split(/[.[]/)[0] ?? '';
    if (field !== '' && !Object.hasOwn(out, field)) out[field] = issueText(i.code);
  }
  return out;
}

const FIELDS = [
  'name',
  'autonomy',
  'dailyCap',
  'weeklyCap',
  'fitThreshold',
  'contactEmailOverride',
  'titles',
  'compFloor',
  'compTarget',
  'compCurrency',
  'compBasis',
  'locations',
  'workModes',
  'companySizes',
  'industries',
  'excludedCompanyNames',
  'startDate',
  'value',
] as const;

/** `?fe=name.too_small,dailyCap.too_big`: the redirect carries codes only, never messages. */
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

export const NOTICE_TEXT: Readonly<Record<string, string>> = {
  created: 'Profile created.',
  duplicated: 'Profile copied. The copy is named after the original.',
  archived: 'Profile archived. Its applications stay where they are.',
  made_default: 'This is now your default profile.',
  saved: 'Settings saved.',
  title_added: 'Target title added.',
  title_removed: 'Target title removed.',
  prefs_saved: 'Preferences saved.',
  answer_saved: 'Answer saved for this profile.',
  answer_cleared: 'Answer cleared. This profile uses your account answer again.',
};

export const FAILURE_TEXT: Readonly<Record<string, string>> = {
  invalid: 'Check the highlighted fields and try again.',
  limit_reached: 'You have reached the limit for profiles. Archive one first.',
  signed_out: 'Your session ended. Sign in again.',
  not_found: 'That profile was not found.',
  unavailable: 'Profiles are unavailable right now. Nothing was changed.',
};

export const failureText = (reason: string): string =>
  Object.hasOwn(FAILURE_TEXT, reason)
    ? (FAILURE_TEXT[reason] ?? 'Profiles are unavailable right now. Nothing was changed.')
    : 'Profiles are unavailable right now. Nothing was changed.';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isId = (v: string): boolean => UUID.test(v);

/** Ids in priority order, as the titles route stores them. */
export function titleIds(p: Profile): string[] {
  return [...p.titles]
    .sort((a, b) => (a.priority ?? 1e9) - (b.priority ?? 1e9))
    .map((t) => t.titleId);
}

export const addTitle = (ids: readonly string[], id: string): string[] =>
  ids.includes(id) ? [...ids] : [...ids, id];
export const removeTitle = (ids: readonly string[], id: string): string[] =>
  ids.filter((x) => x !== id);

/** A blank optional number is "not set" (null); text that is not a number is 'invalid' (never sent). */
export function optionalNumber(raw: string): number | null | 'invalid' {
  const t = raw.trim();
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : 'invalid';
}

/** Where an answer comes from, by the API's resolution kind (never the value). */
export const RESOLUTION_TEXT: Readonly<Record<string, string>> = {
  account: 'Uses your account answer.',
  profile_override: 'This profile has its own answer.',
  user_answer: 'Uses an answer you gave earlier.',
  pack: 'Uses a ready-made answer for this kind of role.',
  compose: 'Autopilot writes this one from your experience.',
  needs_you: 'Autopilot will ask you when this comes up.',
};

/** `salary_expectation` -> `Salary expectation`. */
export function intentLabel(key: string): string {
  const t = key.replace(/_/g, ' ').trim();
  return t === '' ? key : t.charAt(0).toUpperCase() + t.slice(1);
}
