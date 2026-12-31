/**
 * View models for the Experience bank (T-721). Pure. Fixed plain-language strings; the only
 * user text rendered is the user's own item titles and fact text.
 */
import type { ExperienceFact, ExperienceItem } from '@autopilot/contracts';

type DatePoint = { date: string; precision: 'year' | 'month' } | null;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function point(p: DatePoint): string | null {
  if (p === null) return null;
  const [y = '', m = ''] = p.date.split('-');
  const month = Number(m);
  return p.precision === 'month' && month >= 1 && month <= 12
    ? `${MONTHS[month - 1] ?? ''} ${y}`
    : y;
}

/** `Mar 2021 to Present`, `2019 to 2022`, or an empty string when no dates are known. */
export function dateRange(item: Pick<ExperienceItem, 'start' | 'end' | 'isCurrent'>): string {
  const start = point(item.start);
  const end = item.isCurrent ? 'Present' : point(item.end);
  if (start === null && end === null) return '';
  if (start === null) return `Until ${end ?? ''}`;
  return end === null ? `From ${start}` : `${start} to ${end}`;
}

/** A month input (`2021-03`) or a year (`2021`) as the API's date input; blank is not set. */
export function dateFromInput(
  raw: string,
): { date: string; precision: 'year' | 'month' } | null | 'invalid' {
  const t = raw.trim();
  if (t === '') return null;
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(t)) return { date: `${t}-01`, precision: 'month' };
  if (/^\d{4}$/.test(t)) return { date: `${t}-01-01`, precision: 'year' };
  return 'invalid';
}

/** Back into a month input's value. */
export function monthValue(p: DatePoint): string {
  if (p === null) return '';
  return p.precision === 'month' ? p.date.slice(0, 7) : p.date.slice(0, 4);
}

export interface FactBadge {
  readonly label: string;
  readonly tone: 'neutral' | 'attention' | 'success';
}

export function factBadges(f: ExperienceFact): FactBadge[] {
  const out: FactBadge[] = [];
  if (f.isNew) out.push({ label: 'New: please review', tone: 'attention' });
  if (f.verified) out.push({ label: 'Verified', tone: 'success' });
  if (f.userEdited) out.push({ label: 'Edited by you', tone: 'neutral' });
  if (f.origin === 'user') out.push({ label: 'Added by you', tone: 'neutral' });
  if (f.neverUse) out.push({ label: 'Never used', tone: 'attention' });
  return out;
}

export const KIND_TEXT: Readonly<Record<string, string>> = {
  role: 'Job',
  education: 'Education',
  volunteer: 'Volunteering or activity',
  project: 'Project',
};

/** Prompts that help someone with little paid work find their evidence (T-844). */
export const EVIDENCE_IDEAS: readonly {
  readonly title: string;
  readonly prompt: string;
  readonly kind: 'role' | 'education' | 'volunteer' | 'project';
}[] = [
  {
    title: 'Projects',
    prompt: 'What did you build, write, design or fix, at school or on your own? Who used it?',
    kind: 'project',
  },
  {
    title: 'Coursework',
    prompt: 'Which course had a big assignment, a lab or a thesis? What did you do in it?',
    kind: 'education',
  },
  {
    title: 'Part-time and summer work',
    prompt: 'A shop, a cafe, tutoring for pay, an internship: what were you trusted with?',
    kind: 'role',
  },
  {
    title: 'Clubs and teams',
    prompt: 'What did you organise, run or keep going? How many people came?',
    kind: 'volunteer',
  },
  {
    title: 'Volunteering',
    prompt: 'Who did you help, how often, and what changed?',
    kind: 'volunteer',
  },
  {
    title: 'Caring for someone',
    prompt: 'Only if you want to share it: what did you plan, manage or learn?',
    kind: 'volunteer',
  },
];

export const EXPERIENCE_NOTICE: Readonly<Record<string, string>> = {
  item_added: 'Added.',
  item_saved: 'Saved.',
  item_deleted: 'Removed, with its facts.',
  fact_added: 'Fact added. Verify it when you are sure it is right.',
  fact_saved: 'Fact saved. A fact you edit is your own claim, so verify it again.',
  fact_deleted: 'Fact removed.',
  fact_verified: 'Marked as verified. Autopilot may now use it.',
  fact_unverified: 'Marked as not verified.',
  never_on: 'Autopilot will never use this fact.',
  never_off: 'Autopilot may use this fact again.',
};

export const EXPERIENCE_FAILURE: Readonly<Record<string, string>> = {
  invalid: 'Check the highlighted fields and try again.',
  import_type: 'Choose a PDF or a Word (.docx) file of 4 MB or less.',
  import_not_clean: 'That file did not pass our safety check, so it was not imported.',
  import_checking: 'We are still checking your file. Wait a minute, then upload it again.',
  limit_reached: 'You have reached a limit for your experience bank.',
  signed_out: 'Your session ended. Sign in again.',
  not_found: 'That was not found. It may have been removed.',
  unavailable: 'Your experience bank is unavailable right now. Nothing was changed.',
};

export const experienceFailure = (reason: string): string =>
  Object.hasOwn(EXPERIENCE_FAILURE, reason)
    ? (EXPERIENCE_FAILURE[reason] ?? 'Your experience bank is unavailable right now.')
    : 'Your experience bank is unavailable right now. Nothing was changed.';

/** How many facts still need the user's review (new from an import and not verified). */
export const toReview = (
  items: readonly ExperienceItem[],
  other: readonly ExperienceFact[],
): number =>
  [...items.flatMap((i) => i.facts), ...other].filter((f) => f.isNew && !f.verified).length;
