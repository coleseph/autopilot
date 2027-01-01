import { describe, expect, it } from 'vitest';
import { EMPTY_START_STATE, setFact } from './state.js';
import { applyReadChanges, readByRules } from './read.js';
import { factsOf, idOf, placeId, testLexicon } from './read.fixtures.js';

const val = (text: string) => {
  const { state } = factsOf(text);
  return Object.fromEntries(Object.entries(state.facts).map(([k, v]) => [k, v?.value]));
};

describe('T-866 D3 pay', () => {
  it.each([
    ['$150k', { amount: 150_000, period: 'year' }],
    ['150k', { amount: 150_000, period: 'year' }],
    ['$150,000', { amount: 150_000, period: 'year' }],
    ['150-180k', { amount: 150_000, period: 'year' }],
    ['$58 an hour', { amount: 58, period: 'hour' }],
    ['58/hr', { amount: 58, period: 'hour' }],
    ['six figures', { amount: 100_000, period: 'year' }],
    ['$3,000 a week', { amount: 156_000, period: 'year' }],
    ['$10k a month', { amount: 120_000, period: 'year' }],
  ])('reads %s', (text, pay) => {
    expect(val(`accountant, ${text}`).lowestPay).toMatchObject({ ...pay, currency: 'USD' });
  });

  it('ignores what they make now, other currencies and bare numbers', () => {
    for (const text of [
      'currently making 200k',
      'up to $90k',
      '€90k',
      '90k euros',
      'I have 8 years of experience',
      'I closed $400k in sales',
      'quota of $900k',
      'ARR 250k',
      'I managed 200k in ad spend',
      'I manage a $300k budget',
      'I built a $30k/month business',
      'I saved my company $200k a year',
      'I grew revenue from $10k to $90k',
      'our app has 100k downloads',
      'worked at a 50k person company',
      'my house cost $450k',
      'I need $60k to pay off debt',
      'I donated $30k',
      'I left a $180k job',
      '401k matters to me',
      'good 401k and benefits',
      '$50k in student loans',
      'team of 40k users',
      'I ran 10k races',
      'I run a 5k every weekend',
      'room 150',
    ]) {
      expect(val(`accountant ${text}`).lowestPay, text).toBeUndefined();
    }
  });
});

describe('T-866 D3 eligibility', () => {
  it.each([
    ["I don't need sponsorship", { needsSponsorship: false }],
    ['no visa needed', { needsSponsorship: false }],
    ['no sponsorship needed', { needsSponsorship: false }],
    ['I need sponsorship', { needsSponsorship: true }],
    ['on H-1B', { needsSponsorship: true }],
    ['I am a US citizen', { usPerson: true }],
    ['green card holder', { usPerson: true }],
    ['I have an active clearance', { clearance: 'held' }],
    ['no clearance', { clearance: 'none' }],
    ['not a US citizen or resident', { usPerson: false }],
  ])('%s', (text, facts) => {
    expect(val(`nurse, ${text}`)).toMatchObject(facts);
  });

  it('says nothing when a negating or hedging word is in an unlisted clause', () => {
    for (const text of [
      'not a US citizen',
      'no clearance but can get one',
      'if I need sponsorship',
      'I might need a visa',
      "I can't say if I need sponsorship",
      'never had a clearance',
    ]) {
      const v = val(`nurse, ${text}`);
      expect(v.needsSponsorship, text).toBeUndefined();
      expect(v.usPerson, text).toBeUndefined();
      expect(v.clearance, text).toBeUndefined();
    }
  });
});

describe('T-866 AC 3: eligibility gives nothing about someone else, another time or a bare word', () => {
  it('gives nothing for sentences about a spouse, a plan, the past or a job', () => {
    for (const text of [
      'my wife is a US citizen',
      'I am married to a US citizen',
      'I am applying for a green card',
      'waiting on my green card',
      'soon to be a US citizen',
      'I lost my green card',
      'I am a permanent resident of Canada',
      'citizen of Canada with a US green card application pending',
      'my husband needs sponsorship',
      'I used to need sponsorship',
      'I was on an H1B before my green card',
      'I require a visa to travel only',
      'I work on opt-in marketing',
      'roles with clearance requirements',
      'looking for jobs with top secret clearance work',
      'no, I am a US citizen',
      'my dad has a clearance',
      'jobs that need a clearance',
      'do I need sponsorship for this',
      'I need a visa for my trip',
      'I am a green card lawyer',
      'I am an American citizen services officer',
      "I'm a permanent resident in the UK",
      'I have clearance from my doctor to work',
      'I am cleared to start in June',
      'will I need sponsorship?',
    ]) {
      const v = val(`nurse, ${text}`);
      expect(v.needsSponsorship, text).toBeUndefined();
      expect(v.usPerson, text).toBeUndefined();
      expect(v.clearance, text).toBeUndefined();
    }
  });

  it('still reads what the person says about themselves', () => {
    expect(val("nurse, I'm on OPT")).toMatchObject({ needsSponsorship: true });
    expect(val('nurse, I have a green card')).toMatchObject({ usPerson: true });
  });
});

describe('T-866 D3 work, mode, level', () => {
  it('reads work types, and "full time" says nothing', () => {
    expect(val('welder contract')).toMatchObject({ workType: ['contract'] });
    expect(val('welder full time').workType).toBeUndefined();
    expect(val('nurse internship')).toMatchObject({ workType: ['internship'] });
    expect(val('nurse no contract')).toMatchObject({ workType: ['permanent'] });
  });

  it('reads modes; "not" leaves the other modes', () => {
    expect(val('nurse remote').where).toEqual({ modes: ['remote'], places: [], states: [] });
    expect(val('nurse actually not remote').where).toMatchObject({ modes: ['hybrid', 'onsite'] });
    expect(val('nurse hybrid instead of remote').where).toMatchObject({ modes: ['hybrid'] });
  });

  it('takes the level off the title and keeps the title level-free', () => {
    expect(val('senior backend engineer')).toMatchObject({
      titles: [idOf('Backend Engineer')],
      level: 'senior',
    });
    expect(val('engineering manager')).toMatchObject({
      titles: [idOf('Engineering Manager')],
      level: 'manager',
    });
    expect(val('product manager').level).toBeUndefined();
    expect(val('new grad nurse')).toMatchObject({ level: 'junior' });
    expect(val('software engineer, 8 years').level).toBeUndefined();
    expect(val('software engineer intern')).toMatchObject({ workType: ['internship'] });
  });

  it('maps an alias to its canonical title', () => {
    expect(val('software developer').titles).toEqual([idOf('Software Engineer')]);
  });
});

describe('T-866 D3 a state name inside a name is no place', () => {
  it.each([
    'georgia tech grad, software engineer',
    'ohio state alum looking for product manager roles',
    'studied at arizona state, nurse',
    'texas instruments engineer looking for new role',
    'washington post reporter wants data journalism',
    'indiana jones fan, archaeologist',
    'virginia tech software engineer, remote',
  ])('%s', (text) => {
    const where = val(text).where as { states: string[]; places: unknown[] } | undefined;
    expect(where?.states ?? []).toEqual([]);
    expect(where?.places ?? []).toEqual([]);
  });

  it('keeps remote, and still reads a state after a lead, a place, or as the answer', () => {
    expect(val('virginia tech software engineer, remote').where).toMatchObject({
      modes: ['remote'],
    });
    expect(val('nurse in Georgia').where).toMatchObject({ states: ['US-GA'] });
    expect(val('nurse near texas').where).toMatchObject({ states: ['US-TX'] });
    expect(val('nurse in austin or texas').where).toMatchObject({ states: ['US-TX'] });
    const lex = testLexicon();
    const asked = { ...EMPTY_START_STATE, asked: ['where' as const] };
    const r = applyReadChanges(asked, readByRules('Texas', lex, asked).changes);
    expect(r.facts.where?.value.states).toEqual(['US-TX']);
    expect(readByRules('Texas', lex, EMPTY_START_STATE).changes).toEqual([]);
  });
});

describe('T-866 D3 places', () => {
  it('reads state words and codes only where the rules say', () => {
    expect(val('nurse in Georgia').where).toMatchObject({ states: ['US-GA'] });
    expect(val('jobs in georgia').where).toMatchObject({ states: ['US-GA'] });
    expect(val('welder, Jackson, MS').where).toMatchObject({
      places: [{ placeId: placeId('Jackson', 'US-MS') }],
    });
    expect(val('Hi, nurse in LA').where).toMatchObject({
      places: [{ placeId: placeId('Los Angeles', 'US-CA') }],
    });
    // "or" is a word, not Oregon; "me" and "in" are words.
    expect(val('nurse in Portland or remote').where).toMatchObject({
      modes: ['remote', 'hybrid', 'onsite'],
      places: [{ placeId: placeId('Portland', 'US-OR') }],
    });
    expect(val('nurse help me in austin').where).toMatchObject({
      places: [{ placeId: placeId('Austin', 'US-TX') }],
    });
  });

  it('a one-word place that is also a work word needs "in", "near" or a state', () => {
    expect(val('mobile engineer').where).toBeUndefined();
    expect(val('mobile engineer in mobile').where).toMatchObject({
      places: [{ placeId: placeId('Mobile', 'US-AL') }],
    });
    expect(val('reading').where).toBeDefined();
  });

  it('two places of one name: the larger wins at five times, else a choice', () => {
    const r = factsOf('nurse in portland');
    expect(r.state.facts.where?.value.places).toHaveLength(1);
    const choice = factsOf('nurse in springfield');
    expect(choice.state.facts.where).toBeUndefined();
    expect(choice.result.choices[0]?.options).toHaveLength(3);
    expect(factsOf('nurse in springfield mo').state.facts.where?.value.places).toHaveLength(1);
  });

  it('a message can add or replace', () => {
    const lex = testLexicon();
    const first = readByRules('nurse in austin', lex, EMPTY_START_STATE);
    const s1 = applyReadChanges(EMPTY_START_STATE, first.changes);
    const add = applyReadChanges(s1, readByRules('also houston', lex, s1).changes);
    expect(add.facts.where?.value.places).toHaveLength(2);
    const replace = applyReadChanges(s1, readByRules('houston', lex, s1).changes);
    expect(replace.facts.where?.value.places).toEqual([
      { placeId: placeId('Houston', 'US-TX'), radiusKm: 50 },
    ]);
    const noWelder = applyReadChanges(s1, readByRules('welder instead', lex, s1).changes);
    expect(noWelder.facts.titles?.value).toEqual([idOf('Welder')]);
  });
});

describe('T-866 D3 typos and answers', () => {
  it('repairs a word one edit from exactly one title or place word, then rereads', () => {
    expect(val('softwre enginer in seatle')).toMatchObject({
      titles: [idOf('Software Engineer')],
      where: { places: [{ placeId: placeId('Seattle', 'US-WA') }] },
    });
  });

  it('never repairs a common word', () => {
    expect(val('looking for cooking')).toEqual({});
  });

  it('a bare yes, no or number answers the open question, and means nothing otherwise', () => {
    const lex = testLexicon();
    const asked = { ...EMPTY_START_STATE, asked: ['needsSponsorship' as const] };
    expect(applyReadChanges(asked, readByRules('yes', lex, asked).changes).facts).toMatchObject({
      needsSponsorship: { value: true },
    });
    expect(readByRules('yes', lex, EMPTY_START_STATE).changes).toEqual([]);
    const pay = { ...EMPTY_START_STATE, asked: ['lowestPay' as const] };
    expect(
      applyReadChanges(pay, readByRules('120000', lex, pay).changes).facts.lowestPay?.value,
    ).toMatchObject({ amount: 120_000 });
    const clearance = setFact({ ...EMPTY_START_STATE, asked: ['clearance' as const] }, 'level', {
      value: 'senior',
      origin: 'said',
      confirmed: false,
    });
    expect(readByRules('no', lex, clearance).changes[0]).toMatchObject({ value: 'none' });
  });
});

describe('T-866 property: what the reader returns is always valid', () => {
  it('returns only known ids and positions that exist, and a state that parses', async () => {
    const { StartState } = await import('@autopilot/contracts');
    const lex = testLexicon();
    const texts = [
      '',
      ' , , ',
      'a'.repeat(2000),
      'nurse '.repeat(300),
      'remote hybrid onsite not remote not hybrid',
      'springfield springfield springfield',
      '$$$ 150k 150k 150k 58/hr',
    ];
    for (const text of texts) {
      const r = readByRules(text, lex, EMPTY_START_STATE);
      const max = text.split(/\s+/u).length + 2_000;
      for (const c of r.changes) expect(c.from.every((i) => i >= 0 && i < max)).toBe(true);
      expect(StartState.safeParse(applyReadChanges(EMPTY_START_STATE, r.changes)).success).toBe(
        true,
      );
    }
  });
});

describe('T-866 part 2: "at" is an employer, not a state', () => {
  it('does not read a bare state after "at", and still reads it after "in"', () => {
    const lex = testLexicon();
    for (const t of ['working at texas roadhouse', 'cook at texas roadhouse']) {
      expect(
        readByRules(t, lex, EMPTY_START_STATE).changes.find((c) => c.key === 'where'),
        t,
      ).toBeUndefined();
    }
    expect(
      readByRules('cook in texas', lex, EMPTY_START_STATE).changes.find((c) => c.key === 'where'),
    ).toBeDefined();
  });
});
