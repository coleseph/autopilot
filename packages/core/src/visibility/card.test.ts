import { describe, expect, it } from 'vitest';
import {
  bandOfRank,
  buildCard,
  CARD_K,
  CARD_MAX_SKILLS,
  isSkillKey,
  LEVEL_BANDS,
  regionCodes,
  regionCovers,
  type BuiltCard,
  type CardFacts,
  type CardTuple,
  type RegionLadder,
} from './card.js';

/** The matching rule of app_visibility_match_count, over an in-memory list of live cards. */
export const matches = (card: CardTuple, filter: CardTuple): boolean =>
  card.roleFamilyId === filter.roleFamilyId &&
  card.levelBand === filter.levelBand &&
  (filter.regionCode === null || regionCovers(filter.regionCode, card.regionCode)) &&
  filter.skillKeys.every((s) => card.skillKeys.includes(s)) &&
  (filter.workModes.length === 0 || filter.workModes.some((m) => card.workModes.includes(m)));

const counterOver = (live: readonly CardTuple[]) => (t: CardTuple) =>
  Promise.resolve(live.filter((c) => matches(c, t)).length);

const FAMILY = 'family-1';
const AUSTIN: RegionLadder = { country: 'US', state: 'TX', metro: 'austin' };
const NOTHING = {
  skills: false,
  region: false,
  workModes: false,
  relocationOk: false,
  activeThisMonth: false,
} as const;
const facts = (over: Partial<CardFacts> = {}): CardFacts => ({
  roleFamilyId: FAMILY,
  levelBand: 'senior',
  skillKeys: [],
  region: AUSTIN,
  workModes: ['remote'],
  relocationOk: true,
  activeThisMonth: true,
  chosen: NOTHING,
  ...over,
});
const live = (n: number, over: Partial<CardTuple> = {}): CardTuple[] =>
  Array.from({ length: n }, () => ({
    roleFamilyId: FAMILY,
    levelBand: 'senior',
    regionCode: 'US/TX/austin',
    skillKeys: [],
    workModes: ['remote' as const],
    ...over,
  }));
const cardOf = (o: Awaited<ReturnType<typeof buildCard>>): BuiltCard => {
  if (o.kind !== 'card') throw new Error('expected a card');
  return o.card;
};

describe('T-975 AC 1: the card holds only what was chosen', () => {
  it('shares role family and level band and nothing else by default', async () => {
    const c = cardOf(await buildCard(facts({ skillKeys: ['go'] }), counterOver(live(9))));
    expect(c).toMatchObject({
      regionCode: null,
      skillKeys: [],
      workModes: [],
      relocationOk: null,
      activeThisMonth: null,
    });
  });

  it('adds each chosen fact', async () => {
    const chosen = {
      skills: true,
      region: true,
      workModes: true,
      relocationOk: true,
      activeThisMonth: true,
    };
    const c = cardOf(
      await buildCard(
        facts({ chosen, skillKeys: ['Go', ' go ', 'SQL'] }),
        counterOver(live(12, { skillKeys: ['go', 'sql'] })),
      ),
    );
    expect(c).toMatchObject({
      regionCode: 'US/TX/austin',
      workModes: ['remote'],
      relocationOk: true,
      activeThisMonth: true,
    });
    expect([...c.skillKeys].sort()).toEqual(['go', 'sql']);
  });
});

describe('T-975 D4: small groups', () => {
  it('holds the card back when fewer than k cards would share it', async () => {
    const held = await buildCard(
      facts({ chosen: { ...NOTHING, region: true } }),
      counterOver(live(CARD_K - 2)),
    );
    expect(held.kind).toBe('held');
    // The held card is the coarsest one: country, no skills, no work modes.
    expect(held.kind === 'held' && held.card).toMatchObject({
      regionCode: 'US',
      skillKeys: [],
      workModes: [],
    });
    expect((await buildCard(facts(), counterOver(live(CARD_K - 1)))).kind).toBe('card');
  });

  it('coarsens the region from metro to state to country', async () => {
    const chosen = { ...NOTHING, region: true };
    const others = [
      ...live(4, { regionCode: 'US/TX/austin' }),
      ...live(7, { regionCode: 'US/TX/dallas' }),
      ...live(4, { regionCode: 'US/CA/sf' }),
    ];
    const c = cardOf(await buildCard(facts({ chosen }), counterOver(others)));
    expect(c.regionCode).toBe('US/TX');
    expect(c.dropped.region).toBe('state');
    const wide = cardOf(
      await buildCard(
        facts({ chosen }),
        counterOver(others.slice(0, 4).concat(live(7, { regionCode: 'US/CA/sf' }))),
      ),
    );
    expect(wide.regionCode).toBe('US');
    expect(wide.dropped.region).toBe('country');
  });

  it('drops the rarest skills first and keeps the common ones', async () => {
    const chosen = { ...NOTHING, skills: true };
    const others = [...live(12, { skillKeys: ['go'] }), ...live(2, { skillKeys: ['go', 'zig'] })];
    const c = cardOf(
      await buildCard(facts({ chosen, skillKeys: ['go', 'zig'] }), counterOver(others)),
    );
    expect(c.skillKeys).toEqual(['go']);
    expect(c.dropped.skills).toEqual(['zig']);
  });

  it('drops skills before it coarsens the region', async () => {
    const chosen = { ...NOTHING, skills: true, region: true };
    const others = [
      ...live(10, { regionCode: 'US/TX/austin', skillKeys: [] }),
      ...live(3, { regionCode: 'US/TX/austin', skillKeys: ['rust'] }),
    ];
    const c = cardOf(await buildCard(facts({ chosen, skillKeys: ['rust'] }), counterOver(others)));
    expect(c).toMatchObject({ regionCode: 'US/TX/austin', skillKeys: [] });
  });

  it('never shows more than five skills', async () => {
    const chosen = { ...NOTHING, skills: true };
    const keys = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    const c = cardOf(
      await buildCard(
        facts({ chosen, skillKeys: keys }),
        counterOver(live(30, { skillKeys: keys })),
      ),
    );
    expect(c.skillKeys).toHaveLength(CARD_MAX_SKILLS);
  });

  it('drops the work modes when they alone make the group too small', async () => {
    const chosen = { ...NOTHING, workModes: true };
    const others = [...live(10, { workModes: ['onsite'] })];
    const c = cardOf(
      await buildCard(facts({ chosen, workModes: ['remote'] }), counterOver(others)),
    );
    expect(c.workModes).toEqual([]);
  });
});

describe('T-975 skill keys', () => {
  it('drops emails, urls, phone numbers and long phrases, and normalises the rest', async () => {
    const chosen = { ...NOTHING, skills: true };
    const keys = [
      'jane.doe@x.com',
      'https://x.io/me',
      '+1 (555) 123-4567',
      'x'.repeat(41),
      '  C++  ',
      'Machine   Learning',
    ];
    const c = cardOf(
      await buildCard(
        facts({ chosen, skillKeys: keys }),
        counterOver(live(30, { skillKeys: ['c++', 'machine learning'] })),
      ),
    );
    expect([...c.skillKeys].sort()).toEqual(['c++', 'machine learning']);
    expect(JSON.stringify(c)).not.toMatch(/@|https|555/);
  });
});

describe('helpers', () => {
  it('maps seniority rank to a level band', () => {
    expect([0, 1, 2, 3, 4, 5, null].map(bandOfRank)).toEqual([
      'entry',
      'entry',
      'mid',
      'senior',
      'staff_plus',
      'staff_plus',
      null,
    ]);
  });

  it('lists a region and everything it sits in, finest first', () => {
    expect(regionCodes(AUSTIN)).toEqual(['US/TX/austin', 'US/TX', 'US']);
    expect(regionCodes({ country: 'US', state: null, metro: null })).toEqual(['US']);
    expect(regionCovers('US/TX', 'US/TX/austin')).toBe(true);
    expect(regionCovers('US/TX', 'US/TXX')).toBe(false);
    expect(regionCovers('US/TX', null)).toBe(false);
  });
});

/** T-975 test 6, card-uniqueness half: a seeded population, then random ones. */
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = <T>(r: () => number, xs: readonly T[], skew = 2): T =>
  xs[Math.min(xs.length - 1, Math.floor(r() ** skew * xs.length))] as T;

const STATES = ['CA', 'TX', 'NY', 'WA', 'FL', 'IL', 'MA', 'CO'];
const CITIES: Record<string, string[]> = {
  CA: ['sf', 'la', 'sd'],
  TX: ['austin', 'dallas'],
  NY: ['nyc'],
};
const SKILLS = Array.from({ length: 60 }, (_, i) => `skill-${String(i)}`);

function candidate(r: () => number, families: number): CardFacts {
  const state = pick(r, STATES);
  const cities = CITIES[state] ?? [];
  const nSkills = 1 + Math.floor(r() * 7);
  return facts({
    roleFamilyId: `f${String(Math.floor(r() ** 2 * families))}`,
    levelBand: pick(r, LEVEL_BANDS, 1),
    skillKeys: Array.from({ length: nSkills }, () => pick(r, SKILLS, 3)),
    region: { country: 'US', state, metro: cities.length > 0 ? pick(r, cities, 1) : null },
    workModes: [pick(r, ['remote', 'hybrid', 'onsite'] as const, 1)],
    chosen: {
      skills: true,
      region: true,
      workModes: r() < 0.7,
      relocationOk: true,
      activeThisMonth: true,
    },
  });
}

interface Stored extends CardTuple {
  visible: boolean;
}

/** The writer's rule: held cards count; a held card turns visible once its coarsest tuple has k. */
function store(all: Stored[], tuple: CardTuple, visible: boolean): void {
  all.push({ ...tuple, visible });
  for (const h of all) {
    if (!h.visible && all.filter((o) => o !== h && matches(o, h)).length + 1 >= CARD_K)
      h.visible = true;
  }
}

async function populate(seed: number, candidates: number, optIn: number, families: number) {
  const r = rng(seed);
  const all: Stored[] = [];
  const optedIn: CardFacts[] = [];
  for (let i = 0; i < candidates; i++) {
    const f = candidate(r, families);
    if (r() < optIn) optedIn.push(f);
  }
  // Candidates join one at a time, then every held one is rebuilt, as the 15-minute sweep does.
  const built: { f: CardFacts; at: Stored }[] = [];
  for (const f of optedIn) {
    const out = await buildCard(f, counterOver(all));
    store(all, out.card, out.kind === 'card');
    built.push({ f, at: all[all.length - 1] as Stored });
  }
  for (const b of built) {
    if (b.at.visible && b.at.skillKeys.length > 0) continue;
    const others = all.filter((o) => o !== b.at);
    const out = await buildCard(b.f, counterOver(others));
    if (out.kind === 'card') Object.assign(b.at, out.card, { visible: true });
  }
  return { all, held: all.filter((c) => !c.visible).length };
}

describe('T-975 test 6: card uniqueness on a seeded population', () => {
  it('every visible card on 3,000 candidates (15% opted in) sits in a group of at least k', async () => {
    const { all } = await populate(975, 3000, 0.15, 3);
    const visible = all.filter((c) => c.visible);
    expect(visible.length).toBeGreaterThan(50);
    for (const c of visible) {
      expect(all.filter((o) => matches(o, c)).length).toBeGreaterThanOrEqual(CARD_K);
    }
  });

  it('a held card is never visible, and a group of fewer than k candidates stays hidden', async () => {
    const { all } = await populate(7, 25, 1, 5);
    for (const c of all.filter((x) => !x.visible)) {
      expect(all.filter((o) => matches(o, c)).length).toBeLessThan(CARD_K);
    }
  });

  it.each([
    [1, 200, 0.5],
    [2, 1000, 0.3],
    [3, 5000, 0.1],
    [4, 400, 1],
    [5, 800, 0.05],
  ] as const)('property: seed %i, %i candidates, opt-in rate %f', async (seed, n, rate) => {
    const { all } = await populate(seed, n, rate, 4);
    for (const c of all.filter((x) => x.visible)) {
      expect(all.filter((o) => matches(o, c)).length).toBeGreaterThanOrEqual(CARD_K);
      expect(c.skillKeys.length).toBeLessThanOrEqual(CARD_MAX_SKILLS);
    }
  });
});

describe('T-975 skill keys (watchdog condition 2 on #820)', () => {
  it('accepts plain skill names', () => {
    for (const k of ['python', 'c++', 'c#', 'react native', 'ci/cd', 'sql 2019', 'k8s'])
      expect(isSkillKey(k), k).toBe(true);
  });
  it('refuses keys with no letter, more than four digits, or the shape of a domain or URL', () => {
    for (const k of [
      '12345',
      '+1 555 0100 12',
      'acme.com',
      'jobs.acme.co.uk',
      'acme.com/team',
      'a.io',
      'x y.com',
      '',
      'UPPER',
      'a'.repeat(41),
    ])
      expect(isSkillKey(k), k).toBe(false);
  });
});
