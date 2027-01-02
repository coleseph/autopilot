/**
 * The start of onboarding on the web (T-853 D3, D5): the one form for titles and place, the words
 * around it, and the line on Today. Pure, so the server action and the pages share it.
 */
import type { OnboardingView, Preferences } from '@autopilot/contracts';
import { startProgress, type StartProgress } from '@autopilot/core';
import type { PreferencesBody } from '@autopilot/app-client/profiles';

export const MAX_START_TITLES = 5;
const PLACE_MAX = 100;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MODES = ['remote', 'hybrid', 'onsite'] as const;
type Mode = (typeof MODES)[number];

/** The steps the one start card saves, in the order they are recorded. */
export const START_CARD_STEPS = ['titles', 'profile', 'targets'] as const;

export interface StartInput {
  readonly titleIds: readonly string[];
  /** The text of the first chosen title, for the profile's name. */
  readonly firstTitle: string;
  readonly place: string;
  readonly modes: readonly Mode[];
}

export type StartError = 'no_title' | 'too_many' | 'no_place';

interface FormLike {
  get(name: string): FormDataEntryValue | null;
  getAll(name: string): FormDataEntryValue[];
}

const text = (v: FormDataEntryValue | null): string => (typeof v === 'string' ? v.trim() : '');

/** What the card still has to ask: the titles, the place, or both (after a claim, one may be saved). */
export interface StartNeeds {
  readonly title: boolean;
  readonly place: boolean;
}

/**
 * Reads the start form. A place is a city or state, or Remote: Hybrid and In the office need a city.
 * When the titles are saved already (a claim), the place alone is enough.
 */
export function parseStart(
  form: FormLike,
  needs: StartNeeds,
): { ok: true; input: StartInput } | { ok: false; error: StartError } {
  const titleIds = [
    ...new Set(
      form
        .getAll('titleId')
        .map(text)
        .filter((v) => ID.test(v)),
    ),
  ];
  if (needs.title && titleIds.length === 0) return { ok: false, error: 'no_title' };
  if (titleIds.length > MAX_START_TITLES) return { ok: false, error: 'too_many' };
  const place = text(form.get('place')).slice(0, PLACE_MAX);
  const modes = MODES.filter((m) => form.getAll('mode').includes(m));
  if (needs.place && place === '' && !modes.includes('remote')) {
    return { ok: false, error: 'no_place' };
  }
  const first = titleIds[0] ?? '';
  const firstTitle = text(form.get(`label:${first}`)).slice(0, 80);
  return { ok: true, input: { titleIds, firstTitle, place, modes } };
}

/**
 * The preferences after the card: what is saved already (a claim may have saved the lowest pay and
 * the work type, T-869), with only the place and the work modes the card asked for changed.
 */
export function startPreferences(input: StartInput, current: Preferences): PreferencesBody {
  return {
    compFloor: current.compFloor,
    compTarget: current.compTarget,
    compCurrency: current.compCurrency,
    compBasis: current.compBasis,
    locations:
      input.place === ''
        ? current.locations.map((l) => ({ text: l.text, radiusMiles: l.radiusMiles }))
        : [{ text: input.place }],
    workModes: input.modes.length === 0 ? [...current.workModes] : [...input.modes],
    workTypes: [...current.workTypes],
    relocationOk: current.relocationOk,
    companySizes: [...current.companySizes],
    industries: [...current.industries],
    // T-854: the career stage and graduation month are kept as saved.
    careerStage: current.careerStage,
    graduation: current.graduation,
    // As the preferences page sends them: by name, resolved again by the server.
    excludedCompanyNames: [
      ...current.excludedCompanies.map((c) => c.name),
      ...current.unresolvedCompanyNames,
    ],
    visaSponsorshipNeeded: current.visaSponsorshipNeeded,
    startDate: current.startDate,
  };
}

export const START_ERROR_TEXT: Record<StartError | 'unavailable', string> = {
  no_title: 'Choose at least one title from the search results.',
  too_many: `Choose at most ${String(MAX_START_TITLES)} titles. You can add more on Profiles later.`,
  no_place: 'Say where you can work: a city, or tick Remote.',
  unavailable:
    'Something went wrong on our side. Nothing you chose is lost: try again in a moment.',
};

/** "Step 2 of 6, about 4 minutes left" (D5). */
export function progressLine(p: StartProgress): string {
  if (p.done) return 'You are set up';
  const minutes = p.minutesLeft <= 1 ? 'about a minute' : `about ${String(p.minutesLeft)} minutes`;
  return `Step ${String(p.step)} of ${String(p.of)}, ${minutes} left`;
}

/** Whether the first jobs belong on the page: the place is saved, and the start is still going. */
export function showFirstJobs(view: OnboardingView): boolean {
  const targets = view.steps.find((s) => s.id === 'targets')?.status;
  return targets === 'done' && !startProgress(view).done;
}

export { startProgress };
