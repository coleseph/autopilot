/**
 * The preferences form's fields and how its text becomes the whole request body (T-921 D8). Parsing
 * is app-client's `inputFromForm`, the same function web uses, so there is one definition of how
 * text becomes a body. Values are strings; a list is one entry per line, and a choice among several
 * is a comma-joined set.
 */
import {
  excludedText,
  formatLocations,
  inputFromForm,
  issueText,
  triValue,
  type FormLike,
  type PreferencesBody,
} from '@autopilot/app-client/profiles';
import type { Preferences } from '@autopilot/contracts';

/** Every field of the preferences body the form sends; the contract's `excludedCompanyIds` is replaced by names. */
export const PREFERENCE_FIELDS = [
  'compFloor',
  'compTarget',
  'compCurrency',
  'compBasis',
  'locations',
  'workModes',
  'workTypes',
  'relocationOk',
  'careerStage',
  'graduation',
  'companySizes',
  'industries',
  'excludedCompanyNames',
  'visaSponsorshipNeeded',
  'startDate',
] as const;

export type PreferencesForm = Readonly<Record<(typeof PREFERENCE_FIELDS)[number], string>>;

const num = (n: number | null): string => (n === null ? '' : String(n));

export function preferencesForm(p: Preferences): PreferencesForm {
  return {
    compFloor: num(p.compFloor),
    compTarget: num(p.compTarget),
    compCurrency: p.compCurrency,
    compBasis: p.compBasis,
    locations: formatLocations(p),
    workModes: p.workModes.join(','),
    workTypes: p.workTypes.join(','),
    relocationOk: triValue(p.relocationOk),
    careerStage: p.careerStage ?? '',
    graduation: p.graduation ?? '',
    companySizes: p.companySizes.join(','),
    industries: p.industries.join('\n'),
    excludedCompanyNames: excludedText(p),
    visaSponsorshipNeeded: triValue(p.visaSponsorshipNeeded),
    startDate: p.startDate ?? '',
  };
}

const MULTI = new Set<string>(['workModes', 'workTypes', 'companySizes']);

function asFormLike(form: PreferencesForm): FormLike {
  return {
    get: (name) => (name in form ? form[name as keyof PreferencesForm] : undefined),
    getAll: (name) =>
      MULTI.has(name) ? form[name as keyof PreferencesForm].split(',').filter((v) => v !== '') : [],
  };
}

export type PreferencesInput =
  | { readonly ok: true; readonly input: PreferencesBody }
  | { readonly ok: false; readonly errors: Readonly<Record<string, string>> };

export function preferencesInput(form: PreferencesForm): PreferencesInput {
  const built = inputFromForm(asFormLike(form));
  return built.ok
    ? { ok: true, input: built.body }
    : { ok: false, errors: { [built.field]: issueText('invalid_type') } };
}

/** Adds or removes one value in a comma-joined set, keeping the order of `all`. */
export function toggled(set: string, all: readonly string[], value: string, on: boolean): string {
  const have = new Set(set.split(',').filter((v) => v !== ''));
  if (on) have.add(value);
  else have.delete(value);
  return all.filter((v) => have.has(v)).join(',');
}
