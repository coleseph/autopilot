/**
 * The facts a visitor gives on the landing page chat (T-864, docs/design/T-864.md section 1).
 *
 * No free text: every string here is a closed enum or a uuid, so nothing a person typed can be
 * stored in the facts. A fact without a class does not compile, and `'S3'` is not accepted.
 */
import { z } from 'zod';

export const START_LEVELS = [
  'junior',
  'mid',
  'senior',
  'staff',
  'principal',
  'distinguished',
  'manager',
  'senior_manager',
  'director',
  'senior_director',
  'vp',
  'c_level',
] as const;
export type StartLevel = (typeof START_LEVELS)[number];

export const WORK_TYPES = ['permanent', 'contract', 'internship'] as const;
export type WorkType = (typeof WORK_TYPES)[number];

export const START_WORK_MODES = ['remote', 'hybrid', 'onsite'] as const;

/** Search radii in km; 50 is the default. */
export const RADII_KM = [25, 50, 100, 160] as const;
export type RadiusKm = (typeof RADII_KM)[number];

export const HOURS_PER_YEAR = 2_080;
export const MAX_YEARLY_PAY = 5_000_000;
export const MAX_HOURLY_PAY = 2_500;

const unique = (items: readonly unknown[]) => new Set(items).size === items.length;

export const StartPay = z
  .strictObject({
    amount: z.number().int().positive(),
    period: z.enum(['year', 'hour']),
    currency: z.literal('USD'),
  })
  .refine((p) => p.amount <= (p.period === 'year' ? MAX_YEARLY_PAY : MAX_HOURLY_PAY), {
    error: 'pay out of range',
  });
export type StartPay = z.infer<typeof StartPay>;

/** The yearly figure of a pay, an hourly one at 2,080 hours (the same factor as T-961 D4). */
export function yearlyPay(pay: StartPay): number {
  return pay.period === 'hour' ? pay.amount * HOURS_PER_YEAR : pay.amount;
}

/** The 50 states and DC as ISO 3166-2 codes, as in `geo_places.region` (T-866 section 3). */
export const US_STATE_CODES = [
  'AL',
  'AK',
  'AZ',
  'AR',
  'CA',
  'CO',
  'CT',
  'DE',
  'DC',
  'FL',
  'GA',
  'HI',
  'ID',
  'IL',
  'IN',
  'IA',
  'KS',
  'KY',
  'LA',
  'ME',
  'MD',
  'MA',
  'MI',
  'MN',
  'MS',
  'MO',
  'MT',
  'NE',
  'NV',
  'NH',
  'NJ',
  'NM',
  'NY',
  'NC',
  'ND',
  'OH',
  'OK',
  'OR',
  'PA',
  'RI',
  'SC',
  'SD',
  'TN',
  'TX',
  'UT',
  'VT',
  'VA',
  'WA',
  'WV',
  'WI',
  'WY',
] as const;
export type UsStateCode = (typeof US_STATE_CODES)[number];

export const UsState = z.enum(
  US_STATE_CODES.map((c) => `US-${c}`) as [`US-${UsStateCode}`, ...`US-${UsStateCode}`[]],
);
export type UsState = z.infer<typeof UsState>;

export const StartWhere = z.strictObject({
  modes: z.array(z.enum(START_WORK_MODES)).min(1).max(3).refine(unique, { error: 'modes repeat' }),
  places: z
    .array(
      z.strictObject({ placeId: z.uuid(), radiusKm: z.union(RADII_KM.map((r) => z.literal(r))) }),
    )
    .max(5),
  /** "Jobs in Texas": a role passes when it lies in a city's circle or in one of these states. */
  states: z.array(UsState).max(5).default([]).refine(unique, { error: 'states repeat' }),
});
export type StartWhere = z.infer<typeof StartWhere>;

export const FACT_ORIGINS = ['said', 'tapped', 'resume'] as const;

const fact = <T extends z.ZodType>(
  value: T,
): z.ZodObject<
  {
    value: T;
    origin: z.ZodEnum<{ said: 'said'; tapped: 'tapped'; resume: 'resume' }>;
    confirmed: z.ZodBoolean;
  },
  z.core.$strict
> => z.strictObject({ value, origin: z.enum(FACT_ORIGINS), confirmed: z.boolean() });

export const StartFacts = z.strictObject({
  /** title_catalog ids, no repeats. */
  titles: fact(
    z.array(z.uuid()).min(1).max(5).refine(unique, { error: 'titles repeat' }),
  ).optional(),
  where: fact(StartWhere).optional(),
  level: fact(z.enum(START_LEVELS)).optional(),
  lowestPay: fact(StartPay).optional(),
  workType: fact(
    z.array(z.enum(WORK_TYPES)).min(1).max(3).refine(unique, { error: 'types repeat' }),
  ).optional(),
  needsSponsorship: fact(z.boolean()).optional(),
  usPerson: fact(z.boolean()).optional(),
  clearance: fact(z.enum(['none', 'held'])).optional(),
});
export type StartFacts = z.infer<typeof StartFacts>;

export const FACT_KEYS = [
  'titles',
  'where',
  'level',
  'lowestPay',
  'workType',
  'needsSponsorship',
  'usPerson',
  'clearance',
] as const;
export const FactKey = z.enum(FACT_KEYS);
export type FactKey = z.infer<typeof FactKey>;

/**
 * The class of each fact (doc 05). `where` is S1 here and `profile_preferences.locations` is S2 in
 * the register: T-863 seals the whole state as S2, so the stricter one applies in storage.
 */
export const START_FACT_CLASS = {
  titles: 'S1',
  where: 'S1',
  level: 'S1',
  workType: 'S1',
  lowestPay: 'S2',
  needsSponsorship: 'S2',
  usPerson: 'S2',
  clearance: 'S2',
} as const satisfies Record<keyof StartFacts, 'S1' | 'S2'>;

/** The facts a role can depend on, in table order (the order of preference when asking). */
export const DEPEND_FACTS = [
  'level',
  'workType',
  'needsSponsorship',
  'usPerson',
  'clearance',
] as const;
export type DependFact = (typeof DEPEND_FACTS)[number];

/** What the picker may ask: a depend fact or the lowest pay. Table order. */
export const QUESTION_FACTS = [
  'level',
  'lowestPay',
  'workType',
  'needsSponsorship',
  'usPerson',
  'clearance',
] as const;
export type QuestionFact = (typeof QUESTION_FACTS)[number];

export const WIDENING_KINDS = [
  'add_remote',
  'add_hybrid',
  'add_onsite',
  'wider_radius',
  'lower_pay',
  'similar_titles',
] as const;
export const WideningKind = z.enum(WIDENING_KINDS);
export type WideningKind = z.infer<typeof WideningKind>;

/** A widening carries what it would set. */
export const Widening = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('add_remote') }),
  z.strictObject({ kind: z.literal('add_hybrid') }),
  z.strictObject({ kind: z.literal('add_onsite') }),
  z.strictObject({
    kind: z.literal('wider_radius'),
    radiusKm: z.union(RADII_KM.map((r) => z.literal(r))),
  }),
  z.strictObject({ kind: z.literal('lower_pay'), pay: StartPay }),
  z.strictObject({
    kind: z.literal('similar_titles'),
    titles: z.array(z.uuid()).min(1).max(3).refine(unique, { error: 'titles repeat' }),
  }),
]);
export type Widening = z.infer<typeof Widening>;

/** What T-863 seals and every request reads. A state that does not parse is no state. */
export const StartState = z.strictObject({
  v: z.literal(1),
  facts: StartFacts,
  /** Questions the picker put, answered or skipped. */
  asked: z.array(FactKey).max(8),
  skipped: z.array(FactKey).max(8),
  declined: z.array(WideningKind).max(6),
});
export type StartState = z.infer<typeof StartState>;

/** Counts stop here: a count is 0..10,000 and 10,000 reads "10,000+". */
export const COUNT_STOP = 10_000;
export const stopCount = (n: number): number => Math.min(COUNT_STOP, Math.max(0, n));

/** One depend fact, or two in table order joined with `+`: 15 keys. */
export type FactSet = DependFact | `${DependFact}+${DependFact}`;

/** What the count (T-865) gives the picker. A missing `undecided` key is 0. */
export interface StartCounts {
  readonly fits: number;
  readonly depends: number;
  readonly undecided: Readonly<Partial<Record<FactSet, number>>>;
  /** Of the roles counted in `fits`, how many state pay in USD. */
  readonly fitsStatingPay: number;
  /** What each possible widening would add to `fits`. */
  readonly widenings: readonly { readonly offer: Widening; readonly adds: number }[];
}

export const FIRST_APPLICATION_NEEDS = [
  'resume',
  'legal_name',
  'contact',
  'standard_questions',
] as const;

export type Stage = 'needs_titles' | 'needs_where' | 'can_count';
export function stageOf(facts: StartFacts): Stage {
  if (!facts.titles) return 'needs_titles';
  if (!facts.where) return 'needs_where';
  return 'can_count';
}
