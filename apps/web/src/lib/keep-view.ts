/** Words for the keep page (T-869 D2), and what its form sends. */
import {
  CLEARANCE_LEVELS,
  type ClaimInput,
  type GuestOffer,
  type StartLevel,
  type WorkType,
} from '@autopilot/contracts';
import type { KeepFailure } from './guest-offer-api.js';

const LEVEL: Readonly<Record<StartLevel, string>> = {
  junior: 'Junior',
  mid: 'Mid-level',
  senior: 'Senior',
  staff: 'Staff',
  principal: 'Principal',
  distinguished: 'Distinguished',
  manager: 'Manager',
  senior_manager: 'Senior manager',
  director: 'Director',
  senior_director: 'Senior director',
  vp: 'Vice president',
  c_level: 'C-level',
};
const MODE = { remote: 'Remote', hybrid: 'Hybrid', onsite: 'On-site' } as const;
export const WORK_TYPE: Readonly<Record<WorkType, string>> = {
  permanent: 'Permanent',
  contract: 'Contract',
  internship: 'Internship',
};
const MILES = { 25: 16, 50: 31, 100: 62, 160: 99 } as const;

export interface FactRow {
  readonly label: string;
  readonly text: string;
}

const dollars = (n: number): string => `$${n.toLocaleString('en-US')}`;

/** Everything that "save" writes without a question of its own, in words. */
export function factRows(o: GuestOffer): FactRow[] {
  const rows: FactRow[] = [];
  const add = (label: string, parts: readonly string[]) => {
    if (parts.length > 0) rows.push({ label, text: parts.join(', ') });
  };
  add(
    o.titles.length > 1 ? 'Job titles' : 'Job title',
    o.titles.map((t) => t.name),
  );
  add('Level', o.level === null ? [] : [LEVEL[o.level]]);
  add(
    'Where you work',
    (o.where?.modes ?? []).map((m) => MODE[m]),
  );
  add(
    'Near',
    (o.where?.places ?? []).map((p) => `${p.name} (within ${String(MILES[p.radiusKm])} miles)`),
  );
  add('Anywhere in', o.where?.states ?? []);
  add(
    'Lowest pay',
    o.lowestPay === null
      ? []
      : [`${dollars(o.lowestPay.amount)} ${o.lowestPay.period === 'hour' ? 'an hour' : 'a year'}`],
  );
  add(
    'Kind of work',
    (o.workType ?? []).map((t) => WORK_TYPE[t]),
  );
  return rows;
}

export interface EligibilityRow {
  readonly name: 'needsSponsorship' | 'usPerson' | 'clearance';
  readonly said: string;
  /** The account has an answer already. It stays, so there is nothing to choose. */
  readonly saved: boolean;
  /** One box for "yes, save this", or a list when the answer needs more than was said. */
  readonly options: readonly { readonly value: string; readonly label: string }[];
}

/** The answers that employers may be sent. None is chosen for the person. */
export function eligibilityRows(o: GuestOffer): EligibilityRow[] {
  const rows: EligibilityRow[] = [];
  const box = (value: string) => [{ value, label: 'Yes, save this answer' }];
  if (o.needsSponsorship !== null)
    rows.push({
      name: 'needsSponsorship',
      said: o.needsSponsorship.value
        ? 'You need a visa sponsor to work in the US, now or later.'
        : 'You do not need a visa sponsor to work in the US, now or later.',
      saved: o.needsSponsorship.saved,
      options: box(o.needsSponsorship.value ? 'yes' : 'no'),
    });
  if (o.usPerson !== null)
    rows.push({
      name: 'usPerson',
      said: o.usPerson.value
        ? 'You are a US citizen or permanent resident.'
        : 'You are not a US citizen or permanent resident.',
      saved: o.usPerson.saved,
      options: box(o.usPerson.value ? 'yes' : 'no'),
    });
  if (o.clearance !== null)
    rows.push({
      name: 'clearance',
      said:
        o.clearance.value === 'none'
          ? 'You do not hold a security clearance.'
          : 'You hold a security clearance.',
      saved: o.clearance.saved,
      options:
        o.clearance.value === 'none'
          ? box('none')
          : CLEARANCE_LEVELS.map((l) => ({ value: l, label: l })),
    });
  return rows;
}

interface FormLike {
  get(name: string): unknown;
}
const yesNo = (v: unknown): boolean | undefined =>
  v === 'yes' ? true : v === 'no' ? false : undefined;

/** Only what was ticked. The API refuses an answer that differs from what the browser had said. */
export function claimFromForm(form: FormLike): ClaimInput | null {
  const seen = form.get('seen');
  if (typeof seen !== 'string' || seen === '' || seen.length > 64) return null;
  const needsSponsorship = yesNo(form.get('needsSponsorship'));
  const usPerson = yesNo(form.get('usPerson'));
  const clearance = (['none', ...CLEARANCE_LEVELS] as const).find(
    (l) => l === form.get('clearance'),
  );
  return {
    seen,
    eligibility: {
      ...(needsSponsorship === undefined ? {} : { needsSponsorship }),
      ...(usPerson === undefined ? {} : { usPerson }),
      ...(clearance === undefined ? {} : { clearance }),
    },
  };
}

export const KEEP_ERROR: Readonly<Record<KeepFailure, string>> = {
  changed: 'Something here changed since you opened this page. Look it over again before you save.',
  title: 'Pick a job title first. Without one there is nothing to match jobs to.',
  limit: 'You have as many profiles as an account can hold. Archive one, then come back here.',
  busy: 'This was open in two places at once. Try again.',
  unavailable: 'We could not save that. Nothing was changed. Try again in a moment.',
};

/** Said on the page that comes next. */
export const KEPT_TEXT: Readonly<Record<'saved' | 'discarded' | 'nothing', string>> = {
  saved: 'Saved. What you told us is in your new profile.',
  discarded: 'Discarded. Nothing you said before signing in was saved.',
  nothing: 'There was nothing left to save from before you signed in.',
};
