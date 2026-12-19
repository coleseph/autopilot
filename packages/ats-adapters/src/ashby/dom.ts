/**
 * Ashby DOM parser (pure over a DomSnapshot). Ashby has no public form-schema API, so the DOM is
 * the schema source: at plan time on the page the user opened, and at fill time to find the
 * fields a reviewed plan names. It never reads values: the snapshot has none (TM-EXT-05).
 */
import {
  fieldSignature,
  FormSchemaSchema,
  sectionSensitivity,
  type DomSnapshot,
  type FieldAnswerType,
  type FieldFamily,
  type FormField,
  type FormSchema,
  type SnapshotControl,
} from '@autopilot/ats-core';
import { sectionOfLabel, systemField } from './names.js';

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
const YES_NO = /^(yes|no)$/i;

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

function answerTypeOf(
  family: FieldFamily,
  domType: string,
  options: readonly string[],
): FieldAnswerType {
  switch (family) {
    case 'text':
      return DOM_ANSWER[domType] ?? 'text';
    case 'long_text':
      return 'long_text';
    case 'single':
      return options.length === 2 && options.every((o) => YES_NO.test(o))
        ? 'yes_no'
        : 'single_select';
    case 'multi':
      return 'multi_select';
    case 'boolean':
      return 'yes_no';
    case 'file':
      return 'file';
    case 'unsupported':
      return 'text';
  }
}

function toField(name: string, controls: readonly SnapshotControl[]): FormField {
  const first = controls[0] as SnapshotControl;
  const family = familyOf(controls);
  const isGroup = first.type === 'radio' || (first.type === 'checkbox' && controls.length > 1);
  const options = isGroup
    ? controls.map((c) => ({ label: c.label, value: c.optionValue }))
    : first.type === 'select-one'
      ? first.options.filter((o) => o.value !== '').map((o) => ({ label: o.label, value: o.value }))
      : [];
  const label = isGroup ? first.groupLabel : first.label;
  const sys = systemField(name);
  const section = sys?.section ?? sectionOfLabel(label, family === 'boolean');
  const labels = options.map((o) => o.label);
  const accept = first.accept
    .split(',')
    .map((a) => a.trim().replace(/^\./, '').toLowerCase())
    .filter((a) => a !== '');
  const optionSelectors = isGroup
    ? Object.fromEntries(controls.map((c) => [c.label, c.selector]))
    : undefined;
  // A non-group field with several controls of one name, or an option label used twice, is ambiguous.
  const duplicate =
    (!isGroup && controls.length > 1) ||
    (isGroup && new Set(controls.map((c) => c.label)).size !== controls.length);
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
    answerType: answerTypeOf(family, first.type, labels),
    options: family === 'boolean' ? [] : options,
    required: controls.some((c) => c.required),
    section,
    sensitivity: sectionSensitivity(section),
    ...(sys ? { knownIntent: sys.intent } : {}),
    ...(first.maxLength !== null && (family === 'text' || family === 'long_text')
      ? { maxLength: first.maxLength }
      : {}),
    ...(family === 'file' && accept.length ? { accept } : {}),
    locator: {
      selector: first.selector,
      ...(optionSelectors ? { options: optionSelectors } : {}),
      visible: controls.every((c) => c.visible),
      ...(duplicate ? { duplicate: true } : {}),
    },
  };
}

/** The application form's controls: the form holding most named controls. */
function formControls(snap: DomSnapshot): SnapshotControl[] {
  const named = snap.controls.filter(
    (c) => c.name !== '' && !SKIP_TYPES.has(c.type) && !CHALLENGE_NAME.test(c.name),
  );
  const counts = new Map<string, number>();
  for (const c of named) counts.set(c.formId, (counts.get(c.formId) ?? 0) + 1);
  const preferred = counts.has('ashby-application-form')
    ? 'ashby-application-form'
    : [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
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
    visible.find((b) => b.markers.includes('data-qa=btn-submit')) ??
    visible.find((b) => /submit/i.test(b.text));
  return best ? best.selector : null;
}

const CONFIRM =
  /^success$|successfully submitted|application (was |has been )?(submitted|received)/i;

/** A confirmation heading with the form gone: the word "Success" alone on a form is not enough. */
export function isAshbyConfirmation(snap: DomSnapshot): boolean {
  const formGone = formControls(snap).filter((c) => c.visible).length === 0;
  return formGone && snap.headings.some((h) => CONFIRM.test(h.trim()));
}
