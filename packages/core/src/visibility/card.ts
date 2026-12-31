/**
 * The shared candidate card (T-975, docs/design/T-975.md D3 and D4). Pure code: it turns what one
 * candidate chose to share into the coarsest card that still keeps the candidate in a group of at
 * least K, or says the card must be held back. Counts come from the caller, so the same function
 * runs against the database and against a seeded population in a property test.
 */
import { z } from 'zod';

/** The smallest group a card may sit in. It can go up later, never down without review (design 9.2). */
export const CARD_K = 10;
export const CARD_MAX_SKILLS = 5;

export const LEVEL_BANDS = ['entry', 'mid', 'senior', 'staff_plus'] as const;
export type LevelBand = (typeof LEVEL_BANDS)[number];

export const WORK_MODES = ['remote', 'hybrid', 'onsite'] as const;
export type CardWorkMode = (typeof WORK_MODES)[number];

/** What the candidate ticked. Role family and level band are always on; the rest start off. */
export const ChosenFacts = z
  .object({
    skills: z.boolean(),
    region: z.boolean(),
    workModes: z.boolean(),
    relocationOk: z.boolean(),
    activeThisMonth: z.boolean(),
  })
  .strict();
export type ChosenFacts = z.infer<typeof ChosenFacts>;

export const NO_FACTS_CHOSEN: ChosenFacts = {
  skills: false,
  region: false,
  workModes: false,
  relocationOk: false,
  activeThisMonth: false,
};

/** Regions are paths: 'US', 'US/CA', 'US/CA/austin'. A region covers itself and everything under it. */
export interface RegionLadder {
  readonly country: string;
  readonly state: string | null;
  readonly metro: string | null;
}

/** The candidate's own facts, read under their own session. Nothing here leaves unless chosen. */
export interface CardFacts {
  readonly roleFamilyId: string;
  readonly levelBand: LevelBand;
  /** Lower-cased and trimmed skill names, any number. */
  readonly skillKeys: readonly string[];
  readonly region: RegionLadder | null;
  readonly workModes: readonly CardWorkMode[];
  readonly relocationOk: boolean | null;
  readonly activeThisMonth: boolean;
  readonly chosen: ChosenFacts;
}

/** The part of a card an employer can filter on. */
export interface CardTuple {
  readonly roleFamilyId: string;
  readonly levelBand: LevelBand;
  readonly regionCode: string | null;
  readonly skillKeys: readonly string[];
  readonly workModes: readonly CardWorkMode[];
}

export interface BuiltCard extends CardTuple {
  readonly relocationOk: boolean | null;
  readonly activeThisMonth: boolean | null;
  /** What was dropped to reach K, so the candidate can be told. Never read by an employer. */
  readonly dropped: {
    readonly skills: readonly string[];
    readonly region: 'state' | 'country' | 'none' | null;
  };
}

export type CardOutcome =
  | { readonly kind: 'card'; readonly card: BuiltCard }
  /**
   * Even the coarsest card sits in a group under K. `card` is that coarsest card: it is stored but
   * not shown, and it counts toward the group so the first K candidates can appear together (D4).
   */
  | { readonly kind: 'held'; readonly reason: 'too_few_in_group'; readonly card: BuiltCard };

/**
 * Counts the other live cards a filter built from this tuple would return. The candidate's own
 * card is never counted; the builder adds one for the candidate.
 */
export type TupleCounter = (tuple: CardTuple) => Promise<number>;

export function regionCodes(r: RegionLadder): readonly string[] {
  const out: string[] = [];
  if (r.metro !== null && r.state !== null) out.push(`${r.country}/${r.state}/${r.metro}`);
  if (r.state !== null) out.push(`${r.country}/${r.state}`);
  out.push(r.country);
  return out;
}

/** A key is at most 40 characters of [a-z0-9 +#./-]; anything else is dropped, which stops emails, URLs and phone numbers. */
const SKILL_CHARS = /^[a-z0-9 +#./-]{1,40}$/;
const DOMAIN_SHAPED = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(\/.*)?$/;

/**
 * A key needs a letter, at most four digits in all (no phone number, id or year list) and must not
 * look like a domain or a URL (`label.tld`, with or without a path). The same rule is in
 * `app_visibility_write_card`, which refuses a card with any other key (watchdog condition 2 on #820).
 */
export function isSkillKey(key: string): boolean {
  if (!SKILL_CHARS.test(key) || !/[a-z]/.test(key)) return false;
  if ((key.match(/[0-9]/g) ?? []).length > 4) return false;
  return !DOMAIN_SHAPED.test(key.replace(/ /g, ''));
}

export const normaliseSkill = (name: string): string =>
  name.trim().toLowerCase().replace(/\s+/g, ' ');

export function bandOfRank(rank: number | null): LevelBand | null {
  if (rank === null) return null;
  if (rank <= 1) return 'entry';
  if (rank === 2) return 'mid';
  if (rank === 3) return 'senior';
  return 'staff_plus';
}

/** True when a card whose region is `cardRegion` is inside a filter for `filterRegion`. */
export const regionCovers = (filterRegion: string, cardRegion: string | null): boolean =>
  cardRegion !== null && (cardRegion === filterRegion || cardRegion.startsWith(`${filterRegion}/`));

/**
 * Builds the coarsest-necessary card. The order is the design's: drop the rarest skills first (one
 * at a time, down to none), then coarsen the region (metro, state, country) and try the skills
 * again, then drop the work modes, and only then hold the card back. K applies to the whole tuple:
 * a filter for exactly what the card shows must return at least K cards, the candidate included.
 */
export async function buildCard(facts: CardFacts, count: TupleCounter): Promise<CardOutcome> {
  const chosen = facts.chosen;
  const base = { roleFamilyId: facts.roleFamilyId, levelBand: facts.levelBand };
  const ordered = await skillsByPopularity(chosen.skills ? facts.skillKeys : [], base, count);
  const regions: (string | null)[] =
    chosen.region && facts.region !== null ? [...regionCodes(facts.region)] : [null];
  const flags = {
    relocationOk: chosen.relocationOk ? facts.relocationOk : null,
    activeThisMonth: chosen.activeThisMonth ? facts.activeThisMonth : null,
  };
  const modeOptions: (readonly CardWorkMode[])[] = chosen.workModes ? [facts.workModes, []] : [[]];
  const fit = await firstFit({ base, ordered, regions, modeOptions }, count);
  if (fit !== null) {
    const dropped = {
      skills: ordered.filter((k) => !fit.tuple.skillKeys.includes(k)),
      region: regionDropped(chosen.region, fit.regionIndex, regions.length),
    };
    return { kind: 'card', card: { ...fit.tuple, ...flags, dropped } };
  }
  const last = regions.length - 1;
  const dropped = { skills: ordered, region: regionDropped(chosen.region, last, regions.length) };
  const tuple: CardTuple = {
    ...base,
    regionCode: regions[last] ?? null,
    skillKeys: [],
    workModes: [],
  };
  return { kind: 'held', reason: 'too_few_in_group', card: { ...tuple, ...flags, dropped } };
}

interface Search {
  readonly base: Pick<CardTuple, 'roleFamilyId' | 'levelBand'>;
  readonly ordered: readonly string[];
  readonly regions: readonly (string | null)[];
  readonly modeOptions: readonly (readonly CardWorkMode[])[];
}

/** The first tuple, in the design's order, whose filter returns at least K cards with the candidate. */
async function firstFit(
  s: Search,
  count: TupleCounter,
): Promise<{ tuple: CardTuple; regionIndex: number } | null> {
  for (const workModes of s.modeOptions) {
    for (const [regionIndex, regionCode] of s.regions.entries()) {
      for (let n = Math.min(s.ordered.length, CARD_MAX_SKILLS); n >= 0; n--) {
        const tuple: CardTuple = {
          ...s.base,
          regionCode,
          skillKeys: s.ordered.slice(0, n),
          workModes,
        };
        if ((await count(tuple)) + 1 >= CARD_K) return { tuple, regionIndex };
      }
    }
  }
  return null;
}

/** Skill keys, most common in the role family first, so slicing off the end drops the rarest. */
async function skillsByPopularity(
  keys: readonly string[],
  base: Pick<CardTuple, 'roleFamilyId' | 'levelBand'>,
  count: TupleCounter,
): Promise<string[]> {
  const wanted = uniq(keys);
  const popularity = new Map<string, number>();
  for (const key of wanted) {
    popularity.set(
      key,
      await count({ ...base, regionCode: null, skillKeys: [key], workModes: [] }),
    );
  }
  return wanted.sort(
    (a, b) => (popularity.get(b) ?? 0) - (popularity.get(a) ?? 0) || a.localeCompare(b),
  );
}

function regionDropped(
  chosen: boolean,
  index: number,
  total: number,
): 'state' | 'country' | 'none' {
  if (!chosen || index === 0) return 'none';
  return index === total - 1 ? 'country' : 'state';
}

function uniq(keys: readonly string[]): string[] {
  return [...new Set(keys.map(normaliseSkill).filter(isSkillKey))];
}
