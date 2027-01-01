/**
 * The layout of the step on screen (T-754 D7): which fields are visible, what the page calls them
 * and what kind they are. It is built from the value-free page snapshot and holds no value.
 *
 * A layout never leaves the browser. It is used to map fields to our own answer keys and to tell
 * the person which fields are theirs; labels, option texts and selectors are not sent anywhere.
 */
import type { DomSnapshot, SnapshotControl } from '../dom/snapshot.js';
import { isAccountControl } from './page-kind.js';

export type StepFamily =
  'text' | 'long_text' | 'select' | 'radio' | 'checkbox' | 'checkboxes' | 'file';

export interface StepChoice {
  readonly selector: string;
  readonly label: string;
}

export interface StepField {
  /** Selector of the control, or of the first control of a group. Stays in the browser. */
  readonly id: string;
  readonly family: StepFamily;
  readonly label: string;
  readonly groupLabel: string;
  readonly name: string;
  readonly htmlId: string;
  readonly autocomplete: string;
  readonly type: string;
  readonly required: boolean;
  /** Radio and checkbox members, or a select's entries (selector empty for those). */
  readonly choices: readonly StepChoice[];
}

const SKIPPED_TYPES: ReadonlySet<string> = new Set([
  'hidden',
  'submit',
  'button',
  'image',
  'reset',
  'password',
]);

function familyOf(c: SnapshotControl): StepFamily | null {
  if (c.tag === 'textarea') return 'long_text';
  if (c.tag === 'select') return c.type === 'select-one' ? 'select' : null;
  if (c.type === 'file') return 'file';
  if (c.type === 'radio') return 'radio';
  if (c.type === 'checkbox') return 'checkbox';
  return 'text';
}

function choicesOf(c: SnapshotControl, family: StepFamily): StepChoice[] {
  if (family === 'select') return c.options.map((o) => ({ selector: '', label: o.label }));
  return family === 'checkbox' ? [{ selector: c.selector, label: c.label }] : [];
}

function single(c: SnapshotControl, family: StepFamily): StepField {
  return {
    id: c.selector,
    family,
    label: c.label,
    groupLabel: c.groupLabel,
    name: c.name,
    htmlId: c.id,
    autocomplete: c.autocomplete,
    type: c.type,
    required: c.required,
    choices: choicesOf(c, family),
  };
}

function group(members: readonly SnapshotControl[], family: StepFamily): StepField {
  const first = members[0] as SnapshotControl;
  return {
    ...single(first, family),
    label: first.groupLabel !== '' ? first.groupLabel : first.label,
    required: members.some((m) => m.required),
    choices: members.map((m) => ({ selector: m.selector, label: m.label })),
  };
}

const grouped = (c: SnapshotControl, family: StepFamily): boolean =>
  (family === 'radio' || family === 'checkbox') && c.name !== '';
const groupKey = (c: SnapshotControl): string => `${c.type}|${c.formId}|${c.name}`;

/** The visible, fillable fields of the page, in page order. Account controls are never listed. */
export function readStep(snap: DomSnapshot): StepField[] {
  const usable = snap.controls.filter(
    (c) => c.visible && !SKIPPED_TYPES.has(c.type) && !isAccountControl(c) && familyOf(c) !== null,
  );
  const groups = new Map<string, SnapshotControl[]>();
  for (const c of usable) {
    if (!grouped(c, familyOf(c) as StepFamily)) continue;
    groups.set(groupKey(c), [...(groups.get(groupKey(c)) ?? []), c]);
  }
  const out: StepField[] = [];
  for (const c of usable) {
    const family = familyOf(c) as StepFamily;
    if (!grouped(c, family)) {
      out.push(family === 'radio' ? group([c], 'radio') : single(c, family));
      continue;
    }
    const members = groups.get(groupKey(c)) ?? [c];
    if (members[0] !== c) continue;
    if (family === 'radio') out.push(group(members, 'radio'));
    else out.push(members.length > 1 ? group(members, 'checkboxes') : single(c, 'checkbox'));
  }
  return out;
}
