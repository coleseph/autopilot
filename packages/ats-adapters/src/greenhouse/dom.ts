/**
 * Greenhouse DOM parser (pure over a DomSnapshot). Used as the fallback schema source and, at
 * fill time, to find on the live page the fields a reviewed plan names. It never reads values:
 * the snapshot has none (TM-EXT-05).
 */
import {
  FormSchemaSchema,
  type DomSnapshot,
  type FieldAnswerType,
  type FieldFamily,
  type FormField,
  type FormSchema,
  type SnapshotControl,
} from '@autopilot/ats-core';
import { answerTypeOf, buildField } from './api.js';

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
  const base = buildField({
    name,
    label,
    family,
    options,
    required: controls.some((c) => c.required),
  });
  const domAnswer = DOM_ANSWER[first.type];
  const answerType: FieldAnswerType =
    family === 'text' && domAnswer !== undefined
      ? domAnswer
      : answerTypeOf(
          family,
          name,
          options.map((o) => o.label),
        );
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
    ...base,
    answerType,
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
  const preferred = counts.has('application-form')
    ? 'application-form'
    : [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
  return named.filter((c) => c.formId === preferred);
}

export function parseGreenhouseForm(snap: DomSnapshot): FormSchema {
  const groups = new Map<string, SnapshotControl[]>();
  for (const c of formControls(snap)) groups.set(c.name, [...(groups.get(c.name) ?? []), c]);
  const fields = [...groups].map(([name, controls]) => toField(name, controls));
  return FormSchemaSchema.parse({ version: 1, ats: 'greenhouse', source: 'dom', fields });
}

export function greenhouseNextStep(snap: DomSnapshot): string | null {
  const b = snap.buttons.find((x) => x.visible && x.markers.includes('data-step-next'));
  return b ? b.selector : null;
}

export function greenhouseSubmitButton(snap: DomSnapshot): string | null {
  const visible = snap.buttons.filter((b) => b.visible && b.type === 'submit');
  const best =
    visible.find((b) => b.markers.includes('data-qa=btn-submit')) ??
    visible.find((b) => /submit/i.test(b.text));
  return best ? best.selector : null;
}

const CONFIRM = /thank you for applying|application (was |has been )?(submitted|received)/i;

export function isGreenhouseConfirmation(snap: DomSnapshot): boolean {
  return (
    snap.headings.some((h) => CONFIRM.test(h)) ||
    /\/confirmation(\/|$|\?)/.test(new URL(snap.url).pathname)
  );
}

/**
 * The page is signed in to a MyGreenhouse account (T-957 D9). The terms register allows a send by
 * Autopilot only without one, so an uncertain MyGreenhouse control counts as signed in: that costs
 * one press, the other mistake would send from an account. Built from the fixture; a real page has
 * to be checked before the Greenhouse pilot opens (docs/design/T-957.md section 11).
 */
export function isGreenhouseSignedIn(snap: DomSnapshot): boolean {
  return (snap.account ?? []).length > 0;
}
