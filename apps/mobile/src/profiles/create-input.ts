/**
 * The create-profile form's fields and how its text becomes a request (T-921 D3, D4). Mirrors web's
 * create action: the name is required (80 characters), a blank limit means "use my account limit",
 * and text that is not a number is refused beside its field and never sent. The autonomy choices
 * are the ones the create route accepts; `auto` is not among them, and the server stays the gate.
 */
import { issueText, optionalNumber, type NewProfile } from '@autopilot/app-client/profiles';
import { profilesCreate } from '@autopilot/contracts';
import type { SelectOption } from '../ui';

const AUTONOMY_LABEL: Readonly<Record<string, string>> = { manual: 'Manual', one_tap: 'One-tap' };

/** The modes the create route accepts, read from its contract, so a mode it refuses is never offered. */
const CREATE_MODES: readonly string[] = profilesCreate.body.shape.autonomy.unwrap().options;

export const AUTONOMY_OPTIONS: readonly SelectOption[] = [
  { value: '', label: 'Use my account setting' },
  ...CREATE_MODES.map((value) => ({ value, label: AUTONOMY_LABEL[value] ?? value })),
];

export const NAME_MAX = 80;

export interface CreateForm {
  readonly name: string;
  readonly autonomy: string;
  readonly dailyCap: string;
  readonly weeklyCap: string;
}

export const EMPTY_CREATE: CreateForm = { name: '', autonomy: '', dailyCap: '', weeklyCap: '' };

export type CreateInput =
  | { readonly ok: true; readonly input: NewProfile }
  | { readonly ok: false; readonly errors: Readonly<Record<string, string>> };

export function createInput(form: CreateForm): CreateInput {
  const errors: Record<string, string> = {};
  const name = form.name.trim().slice(0, NAME_MAX);
  if (name === '') errors.name = issueText('required');
  const daily = optionalNumber(form.dailyCap);
  if (daily === 'invalid') errors.dailyCap = issueText('invalid_type');
  const weekly = optionalNumber(form.weeklyCap);
  if (weekly === 'invalid') errors.weeklyCap = issueText('invalid_type');
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    input: {
      name,
      ...(form.autonomy === 'manual' || form.autonomy === 'one_tap'
        ? { autonomy: form.autonomy }
        : {}),
      ...(typeof daily === 'number' ? { dailyCap: daily } : {}),
      ...(typeof weekly === 'number' ? { weeklyCap: weekly } : {}),
    },
  };
}
