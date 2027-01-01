/** What a visitor's facts become in a profile (T-869 D5). Pure: the API carries it out in one transaction. */
import {
  yearlyPay,
  type ClaimInput,
  type FactKey,
  type StartFacts,
  type StartLevel,
} from '@autopilot/contracts';
import { stateLocation, type PreferredLocation } from '../preferences/location.js';

/** Where each fact goes. A new fact does not compile until it has a home here. */
export const CLAIM_HOME = {
  titles: 'profile',
  level: 'profile',
  where: 'preferences',
  lowestPay: 'preferences',
  workType: 'preferences',
  needsSponsorship: 'answer',
  usPerson: 'answer',
  clearance: 'answer',
} as const satisfies Record<keyof StartFacts, 'profile' | 'preferences' | 'answer'>;

/** The intent each eligibility fact answers. */
export const ELIGIBILITY_INTENT = {
  needsSponsorship: 'sponsorship_required',
  usPerson: 'export_control',
  clearance: 'security_clearance',
} as const;
export type EligibilityFact = keyof typeof ELIGIBILITY_INTENT;

export interface ClaimPlace {
  readonly name: string;
  /** ISO, such as `US-TX`. */
  readonly region: string | null;
  readonly lat: number;
  readonly lon: number;
}

/** Names for the ids in the facts. An id that is not here is gone from the catalogue. */
export interface ClaimNames {
  readonly titles: ReadonlyMap<string, string>;
  readonly places: ReadonlyMap<string, ClaimPlace>;
}

export interface ClaimPlan {
  readonly profileName: string;
  readonly titleIds: readonly string[];
  readonly level: StartLevel | null;
  readonly preferences: {
    readonly locations: PreferredLocation[];
    readonly workModes: string[];
    readonly workTypes: string[];
    readonly compFloor: number | null;
  };
  readonly answers: readonly { readonly intentKey: string; readonly value: string }[];
  /** The onboarding steps that these facts finish (D6). */
  readonly steps: readonly ('titles' | 'profile' | 'targets')[];
  /** Names of what is saved, for the audit row. Never a value. */
  readonly saved: readonly FactKey[];
}

const MILES_PER_KM = 0.621371;
const PROFILE_NAME_MAX = 80;

/** "Round Rock, TX", the text the preferences form shows. */
export const claimPlaceName = (p: ClaimPlace): string =>
  p.region === null ? p.name : `${p.name}, ${p.region.replace(/^US-/, '')}`;

function location(place: ClaimPlace, radiusKm: number): PreferredLocation {
  return {
    text: claimPlaceName(place),
    kind: 'city',
    city: place.name,
    region: place.region?.replace(/^US-/, '') ?? null,
    country: 'US',
    geo: { lat: place.lat, lng: place.lon },
    resolved: true,
    radiusMiles: Math.round(radiusKm * MILES_PER_KM),
  };
}

/** What the preferences form stores for a place given without a distance. A state has no use for one. */
const FORM_RADIUS_MILES = 25;

/** Whole states ("jobs in Texas"), as the preferences form stores them. */
export const claimStates = (states: readonly string[]): PreferredLocation[] =>
  states.flatMap((s) => {
    const state = stateLocation(s.replace(/^US-/, ''));
    return state === null ? [] : [{ ...state, radiusMiles: FORM_RADIUS_MILES }];
  });

type Confirmed = ClaimInput['eligibility'];

/** False when a confirmed value is not what the visitor's facts say: the person saw something else. */
export function confirmsFacts(facts: StartFacts, yes: Confirmed): boolean {
  const same = (key: 'needsSponsorship' | 'usPerson') =>
    yes[key] === undefined || facts[key]?.value === yes[key];
  const clearance =
    yes.clearance === undefined ||
    facts.clearance?.value === (yes.clearance === 'none' ? 'none' : 'held');
  return same('needsSponsorship') && same('usPerson') && clearance;
}

const yesNo = (v: boolean) => (v ? 'yes' : 'no');

type Answer = { readonly fact: EligibilityFact; readonly value: string };

function answersOf(yes: Confirmed): Answer[] {
  const out: Answer[] = [];
  if (yes.needsSponsorship !== undefined)
    out.push({ fact: 'needsSponsorship', value: yesNo(yes.needsSponsorship) });
  if (yes.usPerson !== undefined) out.push({ fact: 'usPerson', value: yesNo(yes.usPerson) });
  if (yes.clearance !== undefined)
    out.push({ fact: 'clearance', value: yes.clearance === 'none' ? 'None' : yes.clearance });
  return out;
}

function preferencesOf(facts: StartFacts, names: ClaimNames): ClaimPlan['preferences'] {
  const { modes, places, states } = facts.where?.value ?? { modes: [], places: [], states: [] };
  return {
    locations: [
      ...places.flatMap((p) => {
        const place = names.places.get(p.placeId);
        return place ? [location(place, p.radiusKm)] : [];
      }),
      ...claimStates(states),
    ],
    workModes: modes,
    workTypes: facts.workType?.value ?? [],
    compFloor: facts.lowestPay ? yearlyPay(facts.lowestPay.value) : null,
  };
}

/** Null when no title is left: there is nothing to match on, so the person adds one first. */
export function claimPlan(facts: StartFacts, names: ClaimNames, yes: Confirmed): ClaimPlan | null {
  const titleIds = (facts.titles?.value ?? []).filter((id) => names.titles.has(id));
  const first = names.titles.get(titleIds[0] ?? '');
  if (first === undefined) return null;
  const answers = answersOf(yes);
  const confirmed = new Set<FactKey>(answers.map((a) => a.fact));
  return {
    profileName: first.trim().slice(0, PROFILE_NAME_MAX).trim(),
    titleIds,
    level: facts.level?.value ?? null,
    preferences: preferencesOf(facts, names),
    answers: answers.map((a) => ({ intentKey: ELIGIBILITY_INTENT[a.fact], value: a.value })),
    steps: facts.where ? ['titles', 'profile', 'targets'] : ['titles', 'profile'],
    saved: (Object.keys(CLAIM_HOME) as FactKey[]).filter((k) =>
      CLAIM_HOME[k] === 'answer' ? confirmed.has(k) : facts[k] !== undefined,
    ),
  };
}

/** "Accountant", or "Accountant 2" when the account has one by that name. */
export function freeProfileName(name: string, taken: readonly string[]): string {
  const used = new Set(taken.map((t) => t.toLowerCase()));
  for (let n = 1; ; n++) {
    const end = n === 1 ? '' : ` ${String(n)}`;
    const candidate = `${name.slice(0, PROFILE_NAME_MAX - end.length).trim()}${end}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
}
