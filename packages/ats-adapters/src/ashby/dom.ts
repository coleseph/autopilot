/**
 * Ashby DOM parser (pure over a DomSnapshot). Ashby publishes no public application-form API, so
 * the hosted page is the only schema source: this parser builds the schema the plan is made from,
 * and finds the same fields again at fill time. It never reads values: the snapshot has none
 * (TM-EXT-05).
 */
import {
  fieldSignature,
  FormSchemaSchema,
  normalizeLabel,
  sectionSensitivity,
  type DomSnapshot,
  type FieldAnswerType,
  type FieldFamily,
  type FormField,
  type FormSchema,
  type SnapshotControl,
} from '@autopilot/ats-core';
import { answerTypeOf } from '../greenhouse/api.js';
import { ashbySectionOf, ashbySystemField } from './names.js';

const SKIP_TYPES = new Set(['hidden', 'submit', 'button', 'reset', 'image', 'password']);
const CHALLENGE_NAME = /captcha|turnstile|security_code|security-code/i;
const TEXT_TYPES = new Set(['text', 'email', 'tel', 'url', 'number', 'date', 'search', '']);
const DOM_ANSWER: Readonly<Record<string, FieldAnswerType>> = {
  email: 'email',
  tel: 'phone',
  url: 'url',
  number: 'number',
  date: 'date',
};
const FORM_ID = 'ashby-application-form';

function familyOf(controls: readonly SnapshotControl[]): FieldFamily {
  const first = controls[0] as SnapshotControl;
  if (first.type === 'radio') return 'single';
  if (first.type === 'checkbox') return controls.length > 1 ? 'multi' : 'boolean';
  if (first.type === 'select-one') return 'single';
  if (first.type === 'textarea') return 'long_text';
  if (first.type === 'file') return 'file';
  if (first.tag === 'input' && TEXT_TYPES.has(first.type)) return 'text';
  return 'unsupported';
}

function optionsOf(controls: readonly SnapshotControl[], isGroup: boolean) {
  const first = controls[0] as SnapshotControl;
  if (isGroup) return controls.map((c) => ({ label: c.label, value: c.optionValue }));
  if (first.type === 'select-one')
    return first.options
      .filter((o) => o.value !== '')
      .map((o) => ({ label: o.label, value: o.value }));
  return [];
}

function answerType(
  family: FieldFamily,
  first: SnapshotControl,
  labels: readonly string[],
): FieldAnswerType {
  const dom = DOM_ANSWER[first.type];
  if (family === 'text' && dom !== undefined) return dom;
  return answerTypeOf(family, first.name, labels);
}

function toField(name: string, controls: readonly SnapshotControl[]): FormField {
  const first = controls[0] as SnapshotControl;
  const family = familyOf(controls);
  const isGroup = first.type === 'radio' || (first.type === 'checkbox' && controls.length > 1);
  const options = optionsOf(controls, isGroup);
  const labels = options.map((o) => o.label);
  const label = isGroup ? first.groupLabel : first.label;
  const sys = ashbySystemField(name);
  const section = sys?.section ?? ashbySectionOf(normalizeLabel(label));
  const accept = first.accept
    .split(',')
    .map((a) => a.trim().replace(/^\./, '').toLowerCase())
    .filter((a) => a !== '');
  // A non-group field with several controls of one name, or an option label used twice, is ambiguous.
  const duplicate =
    (!isGroup && controls.length > 1) || (isGroup && new Set(labels).size !== controls.length);
  return {
    key: name,
    signature: fieldSignature({
      ats: 'ashby',
      family,
      label,
      options: labels,
      ...(sys ? { systemName: name } : {}),
    }),
    label,
    family,
    answerType: answerType(family, first, labels),
    options: family === 'boolean' ? [] : options,
    required: controls.some((c) => c.required),
    section,
    sensitivity: sectionSensitivity(section),
    ...(sys?.intent !== undefined ? { knownIntent: sys.intent } : {}),
    ...(first.maxLength !== null && (family === 'text' || family === 'long_text')
      ? { maxLength: first.maxLength }
      : {}),
    ...(family === 'file' && accept.length ? { accept } : {}),
    locator: {
      selector: first.selector,
      ...(isGroup
        ? { options: Object.fromEntries(controls.map((c) => [c.label, c.selector])) }
        : {}),
      visible: controls.every((c) => c.visible),
      ...(duplicate ? { duplicate: true } : {}),
    },
  };
}

/** The application form's controls: Ashby's form, else the form holding most named controls. */
function formControls(snap: DomSnapshot): SnapshotControl[] {
  const named = snap.controls.filter(
    (c) => c.name !== '' && !SKIP_TYPES.has(c.type) && !CHALLENGE_NAME.test(c.name),
  );
  const counts = new Map<string, number>();
  for (const c of named) counts.set(c.formId, (counts.get(c.formId) ?? 0) + 1);
  const preferred = counts.has(FORM_ID) ? FORM_ID : [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
  return named.filter((c) => c.formId === preferred);
}

export function parseAshbyForm(snap: DomSnapshot): FormSchema {
  const groups = new Map<string, SnapshotControl[]>();
  for (const c of formControls(snap)) groups.set(c.name, [...(groups.get(c.name) ?? []), c]);
  const fields = [...groups].map(([name, controls]) => toField(name, controls));
  return FormSchemaSchema.parse({ version: 1, ats: 'ashby', source: 'dom', fields });
}

export function ashbyNextStep(snap: DomSnapshot): string | null {
  const b = snap.buttons.find((x) => x.visible && x.markers.includes('data-step-next'));
  return b ? b.selector : null;
}

export function ashbySubmitButton(snap: DomSnapshot): string | null {
  const visible = snap.buttons.filter((b) => b.visible && b.type === 'submit');
  const best =
    visible.find((b) => /submit application/i.test(b.text)) ??
    visible.find((b) => /submit/i.test(b.text));
  return best ? best.selector : null;
}

const CONFIRM = /^success$|application (was |has been )?(successfully )?(submitted|received)/i;

export function isAshbyConfirmation(snap: DomSnapshot): boolean {
  return snap.headings.some((h) => CONFIRM.test(h.trim()));
}
