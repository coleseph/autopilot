/**
 * Form parsing and view helpers for a profile's job preferences (T-721). Pure. The preferences
 * route replaces the whole set, so the form always submits every field and `inputFromForm` builds
 * the whole body; the API validates every value and its issues are shown beside the fields.
 */
import type { Preferences } from '@autopilot/contracts';

export const WORK_MODES = [
  ['remote', 'Remote'],
  ['hybrid', 'Hybrid'],
  ['onsite', 'On-site'],
] as const;
export const WORK_TYPES = [
  ['permanent', 'Permanent'],
  ['contract', 'Contract'],
  ['internship', 'Internship'],
] as const;
/** T-854: "Where are you now?" */
export const CAREER_STAGE_CHOICES = [
  ['student', 'A student'],
  ['recent_graduate', 'A recent graduate'],
  ['working', 'Working'],
  ['between_jobs', 'Between jobs'],
  ['changing_field', 'Changing field'],
] as const;
export const COMPANY_SIZES = ['1-10', '11-50', '51-200', '201-1000', '1001-5000', '5000+'] as const;

/** What the parser reads from a form: a browser `FormData` fits, and so does any plain map. */
export interface FormLike {
  get(name: string): unknown;
  getAll(name: string): unknown[];
}

type Get = (key: string) => string;
const getter =
  (form: FormLike): Get =>
  (key) => {
    const v = form.get(key);
    return typeof v === 'string' ? v : '';
  };

/** One entry per non-blank line, trimmed, without repeats. */
export function lines(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (t !== '' && !seen.has(t.toLowerCase())) {
      seen.add(t.toLowerCase());
      out.push(t);
    }
  }
  return out;
}

/** `Austin, TX | 25` is a place and a radius in miles; the radius is optional. */
export function parseLocations(raw: string): { text: string; radiusMiles?: number }[] {
  return lines(raw).map((l) => {
    const [text = '', miles] = l.split('|');
    const radius = miles === undefined ? Number.NaN : Number(miles.trim());
    return Number.isInteger(radius) && miles?.trim() !== ''
      ? { text: text.trim(), radiusMiles: radius }
      : { text: text.trim() };
  });
}

export const formatLocations = (p: Preferences): string =>
  p.locations
    .map((l) => (l.radiusMiles > 0 ? `${l.text} | ${String(l.radiusMiles)}` : l.text))
    .join('\n');

export const excludedText = (p: Preferences): string =>
  [...p.excludedCompanies.map((c) => c.name), ...p.unresolvedCompanyNames].join('\n');

type Tri = boolean | null;
const tri = (v: string): Tri => (v === 'yes' ? true : v === 'no' ? false : null);
export const triValue = (v: Tri): string => (v === true ? 'yes' : v === false ? 'no' : '');

/** A blank number is "not set"; text that is not a number is 'invalid' (never sent). */
function money(raw: string): number | null | 'invalid' {
  const t = raw.trim().replace(/[, $]/g, '');
  if (t === '') return null;
  const n = Number(t);
  return Number.isInteger(n) ? n : 'invalid';
}

export interface PreferencesBody {
  compFloor: number | null;
  compTarget: number | null;
  compCurrency: string;
  compBasis: 'base' | 'total';
  locations: { text: string; radiusMiles?: number }[];
  workModes: ('remote' | 'hybrid' | 'onsite')[];
  workTypes: (typeof WORK_TYPES)[number][0][];
  relocationOk: Tri;
  careerStage: (typeof CAREER_STAGE_CHOICES)[number][0] | null;
  graduation: string | null;
  companySizes: (typeof COMPANY_SIZES)[number][];
  industries: string[];
  excludedCompanyNames: string[];
  visaSponsorshipNeeded: Tri;
  startDate: string | null;
}

/** The whole body from the form, or the first field whose text is not a number. */
export function inputFromForm(
  form: FormLike,
): { ok: true; body: PreferencesBody } | { ok: false; field: 'compFloor' | 'compTarget' } {
  const get = getter(form);
  const floor = money(get('compFloor'));
  if (floor === 'invalid') return { ok: false, field: 'compFloor' };
  const target = money(get('compTarget'));
  if (target === 'invalid') return { ok: false, field: 'compTarget' };
  const modes = form.getAll('workModes').filter((v): v is string => typeof v === 'string');
  const types = form.getAll('workTypes').filter((v): v is string => typeof v === 'string');
  const sizes = form.getAll('companySizes').filter((v): v is string => typeof v === 'string');
  return {
    ok: true,
    body: {
      compFloor: floor,
      compTarget: target,
      compCurrency: get('compCurrency').trim().toUpperCase() || 'USD',
      compBasis: get('compBasis') === 'total' ? 'total' : 'base',
      locations: parseLocations(get('locations')),
      workModes: WORK_MODES.map(([k]) => k).filter((k) => modes.includes(k)),
      workTypes: WORK_TYPES.map(([k]) => k).filter((k) => types.includes(k)),
      relocationOk: tri(get('relocationOk')),
      careerStage:
        CAREER_STAGE_CHOICES.map(([k]) => k).find((k) => k === get('careerStage')) ?? null,
      graduation: get('graduation').trim() === '' ? null : get('graduation').trim(),
      companySizes: COMPANY_SIZES.filter((s) => sizes.includes(s)),
      industries: lines(get('industries')),
      excludedCompanyNames: lines(get('excludedCompanyNames')),
      visaSponsorshipNeeded: tri(get('visaSponsorshipNeeded')),
      startDate: get('startDate').trim() === '' ? null : get('startDate').trim(),
    },
  };
}
