/**
 * "What I know so far" (doc 21 section 1): one plain line for each fact, so that each can be
 * changed or removed. Names come from the lists the caller holds; a name that is not known is left
 * out of the line rather than shown as an id.
 */
import {
  FACT_KEYS,
  yearlyPay,
  type FactKey,
  type StartFacts,
  type StartLevel,
  type WorkType,
} from '@autopilot/contracts';

export interface PanelNames {
  readonly title: (id: string) => string | null;
  readonly place: (id: string) => string | null;
  readonly state: (code: string) => string | null;
}

export interface PanelLine {
  readonly fact: FactKey;
  readonly label: string;
  readonly text: string;
}

const LEVELS: Readonly<Record<StartLevel, string>> = {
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
  c_level: 'Executive',
};

const WORK: Readonly<Record<WorkType, string>> = {
  permanent: 'Permanent',
  contract: 'Contract',
  internship: 'Internship',
};

const MODES = { remote: 'Remote', hybrid: 'Hybrid', onsite: 'On-site' } as const;

const LABELS: Readonly<Record<FactKey, string>> = {
  titles: 'Work',
  where: 'Place',
  level: 'Level',
  lowestPay: 'Lowest pay',
  workType: 'Kind of job',
  needsSponsorship: 'Visa',
  usPerson: 'US status',
  clearance: 'Clearance',
};

const known = (xs: readonly (string | null)[]): string[] =>
  xs.filter((x): x is string => x !== null);

type Where = NonNullable<StartFacts['where']>['value'];

function whereText(w: Where, names: PanelNames): string {
  const modes = w.modes.map((m) => MODES[m]);
  const places = known(w.places.map((p) => names.place(p.placeId)));
  const states = known(w.states.map((s) => names.state(s)));
  return [...modes, ...places, ...states].join(', ');
}

function payText(pay: NonNullable<StartFacts['lowestPay']>['value']): string {
  if (pay.period === 'hour') return `$${pay.amount.toLocaleString('en-US')} an hour`;
  return `$${yearlyPay(pay).toLocaleString('en-US')} a year`;
}

const yesNo = (v: boolean | undefined, yes: string, no: string): string | null =>
  v === undefined ? null : v ? yes : no;

type Say = (facts: StartFacts, names: PanelNames) => string | null;

const titlesText: Say = (f, names) => {
  const t = known((f.titles?.value ?? []).map((id) => names.title(id)));
  return t.length === 0 ? null : t.join(', ');
};

const clearanceText: Say = (f) => {
  if (f.clearance === undefined) return null;
  return f.clearance.value === 'held'
    ? 'Holds a security clearance'
    : 'Holds no security clearance';
};

const SAY: Readonly<Record<FactKey, Say>> = {
  titles: titlesText,
  where: (f, names) => (f.where === undefined ? null : whereText(f.where.value, names)),
  level: (f) => (f.level === undefined ? null : LEVELS[f.level.value]),
  lowestPay: (f) => (f.lowestPay === undefined ? null : payText(f.lowestPay.value)),
  workType: (f) =>
    f.workType === undefined ? null : f.workType.value.map((w) => WORK[w]).join(', '),
  needsSponsorship: (f) =>
    yesNo(f.needsSponsorship?.value, 'Needs visa sponsorship', 'Needs no visa sponsorship'),
  usPerson: (f) =>
    yesNo(
      f.usPerson?.value,
      'US citizen or permanent resident',
      'Not a US citizen or permanent resident',
    ),
  clearance: clearanceText,
};

export function panelLines(facts: StartFacts, names: PanelNames): PanelLine[] {
  const out: PanelLine[] = [];
  for (const fact of FACT_KEYS) {
    const text = SAY[fact](facts, names);
    if (text !== null && text !== '') out.push({ fact, label: LABELS[fact], text });
  }
  return out;
}
