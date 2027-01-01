/**
 * Wording and view models for "start without a resume" (T-741, page 1 of the mock-ups). Pure.
 * Fixed plain-language strings only: nothing here names a category the screen cut, and no text says
 * that something was cut (T-864 section 5).
 */
import type { ExperienceNote, NoteLabel } from '@autopilot/contracts';
import { monthValue } from './view.js';

type Kind = 'role' | 'education' | 'volunteer' | 'project';

export const NOTE_LABELS: readonly { readonly value: NoteLabel; readonly text: string }[] = [
  { value: 'class_project', text: 'Class project' },
  { value: 'part_time_job', text: 'Part-time job' },
  { value: 'club', text: 'Club or team' },
  { value: 'volunteering', text: 'Volunteering' },
  { value: 'other', text: 'Something else' },
];

export function isNoteLabel(v: string): v is NoteLabel {
  return NOTE_LABELS.some((l) => l.value === v);
}

/** D7: the heading a label starts under; the person may choose another on the confirm card. */
export const LABEL_KIND: Readonly<Record<NoteLabel, Kind>> = {
  class_project: 'project',
  part_time_job: 'role',
  club: 'volunteer',
  volunteering: 'volunteer',
  other: 'project',
};

/** The four headings of the first resume, in the order the confirm card offers them. */
export const KIND_HEADINGS: readonly { readonly value: Kind; readonly text: string }[] = [
  { value: 'role', text: 'Experience' },
  { value: 'project', text: 'Projects' },
  { value: 'volunteer', text: 'Volunteering and activities' },
  { value: 'education', text: 'Education' },
];

export function isKind(v: string): v is Kind {
  return KIND_HEADINGS.some((h) => h.value === v);
}

/** Shown under the box every time; it never says that something was cut. */
export const NOTE_LEAVE_OUT =
  'We leave out contact details and anything about health, religion or background.';

export const NOTE_FAILURE: Readonly<Record<string, string>> = {
  ai_consent_required: 'Allow AI first, then tell us what you did.',
  note_open: 'You already have a note open. Finish it or delete it first.',
  note_changed: 'This note changed. Reload the page to see where it is.',
  write_by_hand: 'This one is best written by hand. Your words are still in the box.',
  nothing_found: 'We could not find anything we could write from. You can write it by hand.',
  read_failed: 'We could not read your note this time. You can try again or write it by hand.',
  over_budget: 'We cannot read more notes today. You can write it by hand.',
  invalid: 'Please check what you wrote and try again.',
  not_found: 'That note is gone. It is kept for 24 hours, so it may have run out.',
  limit_reached: 'Too many tries. Please wait a moment.',
  unavailable: 'This is not available right now. Please try again in a moment.',
};

/** The words for a failed call: the API's code first, then the closed reason. */
export function noteFailureText(code: string | null, reason: string): string {
  if (code !== null && Object.hasOwn(NOTE_FAILURE, code)) return NOTE_FAILURE[code] ?? '';
  return NOTE_FAILURE[reason] ?? NOTE_FAILURE['unavailable'] ?? '';
}

export const RESUME_FAILURE: Readonly<Record<string, string>> = {
  no_confirmed_facts:
    'You have no confirmed lines yet. Confirm some, and your resume appears here.',
  name_missing: 'Your resume needs your name at the top. Add it in your account first.',
  limit_reached: 'The file maker is busy. Try again in a moment.',
  unavailable: 'We could not make the file. Please try again in a moment.',
};

export function resumeFailureText(code: string | null, reason: string): string {
  if (code !== null && Object.hasOwn(RESUME_FAILURE, code)) return RESUME_FAILURE[code] ?? '';
  return RESUME_FAILURE[reason] ?? RESUME_FAILURE['unavailable'] ?? '';
}

/** "Kept until Jan 1, 15:00 UTC": the draft goes after 24 hours (D10). */
export function keptUntil(iso: string): string {
  const d = new Date(iso);
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `Kept until ${months[d.getUTCMonth()] ?? ''} ${String(d.getUTCDate())}, ${hh}:${mm} UTC`;
}

/** The confirm card's starting values, from what was read; blanks stay blank ("You have not said when"). */
export interface ConfirmDefaults {
  readonly title: string;
  readonly organisation: string;
  readonly start: string;
  readonly end: string;
  readonly isCurrent: boolean;
  readonly kind: Kind;
  readonly lines: readonly { readonly ref: number; readonly text: string }[];
}

export function confirmDefaults(note: ExperienceNote): ConfirmDefaults {
  const r = note.reading;
  return {
    title: r?.title ?? '',
    organisation: r?.organisation ?? '',
    start: monthValue(r?.start ?? null),
    end: r?.end === 'present' || r?.end === undefined || r.end === null ? '' : monthValue(r.end),
    isCurrent: r?.end === 'present',
    kind: LABEL_KIND[note.label],
    lines: (r?.facts ?? []).map((f) => ({ ref: f.ref, text: f.text })),
  };
}
