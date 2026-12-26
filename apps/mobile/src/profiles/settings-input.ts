/**
 * The profile settings form's fields and how its text becomes a request (T-921 D4). Mirrors web's
 * update action: a blank optional field clears that setting (null), text that is not a number is
 * refused beside its field and never sent, and `auto` is not offered (it needs step-up on web).
 */
import { issueText, optionalNumber, type ProfileSettings } from '@autopilot/app-client/profiles';
import type { Profile } from '@autopilot/contracts';
import { NAME_MAX } from './create-input';

/** Every field of the update contract's body, in the order the form shows them. */
export const PROFILE_SETTINGS_FIELDS = [
  'name',
  'autonomy',
  'dailyCap',
  'weeklyCap',
  'fitThreshold',
  'contactEmailOverride',
] as const;

export type SettingsForm = Readonly<Record<(typeof PROFILE_SETTINGS_FIELDS)[number], string>>;

const text = (n: number | null): string => (n === null ? '' : String(n));

export function settingsForm(p: Profile): SettingsForm {
  return {
    name: p.name,
    autonomy: p.autonomy ?? '',
    dailyCap: text(p.dailyCap),
    weeklyCap: text(p.weeklyCap),
    fitThreshold: text(p.fitThreshold),
    contactEmailOverride: p.contactEmailOverride ?? '',
  };
}

export type SettingsInput =
  | { readonly ok: true; readonly input: ProfileSettings }
  | { readonly ok: false; readonly errors: Readonly<Record<string, string>> };

export function settingsInput(form: SettingsForm): SettingsInput {
  const errors: Record<string, string> = {};
  const name = form.name.trim().slice(0, NAME_MAX);
  if (name === '') errors.name = issueText('required');
  const numbers = (['dailyCap', 'weeklyCap', 'fitThreshold'] as const).map((key) => {
    const n = optionalNumber(form[key]);
    if (n === 'invalid') errors[key] = issueText('invalid_type');
    return n;
  });
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  const [dailyCap, weeklyCap, fitThreshold] = numbers as (number | null)[];
  const email = form.contactEmailOverride.trim();
  return {
    ok: true,
    input: {
      name,
      // A profile on `auto` keeps it: the phone neither shows nor sends the setting (T-921 D4).
      ...(form.autonomy === 'auto'
        ? {}
        : {
            autonomy:
              form.autonomy === 'manual' || form.autonomy === 'one_tap' ? form.autonomy : null,
          }),
      dailyCap: dailyCap ?? null,
      weeklyCap: weeklyCap ?? null,
      fitThreshold: fitThreshold ?? null,
      contactEmailOverride: email === '' ? null : email,
    },
  };
}
