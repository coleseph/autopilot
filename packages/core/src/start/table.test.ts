import { START_LEVELS, type DependFact, type StartFacts } from '@autopilot/contracts';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { SENIORITY_KEYS } from '../jobs/seniority.js';
import { countRoles, exampleRoles, role } from './roles.fixtures.js';
import { judge, LEVELS_THAT_PASS, type StartRole, type Verdict } from './table.js';

const said = { origin: 'said', confirmed: false } as const;
const f = <T>(value: T) => ({ ...said, value });
const FLOOR_150K: StartFacts = {
  lowestPay: f({ amount: 150_000, period: 'year' as const, currency: 'USD' as const }),
};

describe('T-864 levels', () => {
  it('START_LEVELS is SENIORITY_KEYS without intern', () => {
    expect([...START_LEVELS]).toEqual(SENIORITY_KEYS.filter((k) => k !== 'intern'));
  });

  it('a level passes itself and one step either side on its own ladder, never across', () => {
    expect(LEVELS_THAT_PASS.senior).toEqual(['mid', 'senior', 'staff']);
    expect(LEVELS_THAT_PASS.junior).toEqual(['junior', 'mid']);
    expect(LEVELS_THAT_PASS.manager).toEqual(['manager', 'senior_manager']);
    expect(LEVELS_THAT_PASS.c_level).toEqual(['vp', 'c_level']);
    expect(LEVELS_THAT_PASS.distinguished).toEqual(['principal', 'distinguished']);
  });
});

describe('T-864 AC 3: every row of the table', () => {
  describe.each(START_LEVELS)('level %s', (mine) => {
    it.each(START_LEVELS)('against a %s role', (theirs) => {
      const facts: StartFacts = { level: f(mine) };
      const expected = LEVELS_THAT_PASS[mine].includes(theirs) ? 'fits' : 'out';
      expect(judge(role({ level: theirs }), facts).is).toBe(expected);
    });
    it('a role with no stated level passes, and an intern role ignores the level', () => {
      expect(judge(role(), { level: f(mine) }).is).toBe('fits');
      // An intern role's level is ignored, but it counts as an internship until work types are known.
      expect(judge(role({ level: 'intern' }), { level: f(mine) })).toEqual({
        is: 'depends',
        on: ['workType'],
      });
    });
  });

  it('level unknown: depends unless the role is null, intern, mid or senior', () => {
    for (const l of [null, 'intern', 'mid', 'senior'] as const) {
      expect(judge(role({ level: l, workType: l === 'intern' ? 'permanent' : null }), {}).is).toBe(
        'fits',
      );
    }
    for (const l of START_LEVELS.filter((x) => x !== 'mid' && x !== 'senior')) {
      expect(judge(role({ level: l }), {})).toEqual({ is: 'depends', on: ['level'] });
    }
  });

  it('lowest pay: passes with no stated top, a non-USD range, or a top at or above the floor', () => {
    const j = (r: Partial<StartRole>) => judge(role(r), FLOOR_150K).is;
    expect(j({})).toBe('fits');
    expect(j({ payTopYearly: 100_000, payCurrency: 'EUR' })).toBe('fits');
    expect(j({ payTopYearly: 150_000, payCurrency: 'USD' })).toBe('fits');
    expect(j({ payTopYearly: 149_999, payCurrency: 'USD' })).toBe('out');
    const hourly: StartFacts = { lowestPay: f({ amount: 50, period: 'hour', currency: 'USD' }) };
    expect(judge(role({ payTopYearly: 104_000, payCurrency: 'USD' }), hourly).is).toBe('fits');
    expect(judge(role({ payTopYearly: 103_999, payCurrency: 'USD' }), hourly).is).toBe('out');
  });

  it('pay never makes a role depend', () => {
    expect(judge(role({ payTopYearly: 1, payCurrency: 'USD' }), {}).is).toBe('fits');
  });

  it('work type: contract and temporary share a choice; unknown depends for them and internships', () => {
    const only = (...v: ('permanent' | 'contract' | 'internship')[]): StartFacts => ({
      workType: f(v),
    });
    expect(judge(role({ workType: 'temporary' }), only('contract')).is).toBe('fits');
    expect(judge(role({ workType: 'contract' }), only('permanent')).is).toBe('out');
    expect(judge(role({ workType: 'permanent' }), only('permanent')).is).toBe('fits');
    expect(judge(role({ workType: null }), only('internship')).is).toBe('fits');
    expect(judge(role({ workType: 'internship' }), only('permanent', 'contract')).is).toBe('out');
    expect(judge(role({ workType: 'permanent' }), {}).is).toBe('fits');
    for (const t of ['contract', 'temporary', 'internship'] as const) {
      expect(judge(role({ workType: t }), {})).toEqual({ is: 'depends', on: ['workType'] });
    }
  });

  it('an intern role with no stated type counts as an internship and its level is ignored', () => {
    const intern = role({ level: 'intern' });
    expect(judge(intern, { workType: f(['permanent']) }).is).toBe('out');
    expect(judge(intern, { workType: f(['internship']) }).is).toBe('fits');
    expect(judge(intern, { level: f('director'), workType: f(['internship']) }).is).toBe('fits');
    expect(judge(intern, {})).toEqual({ is: 'depends', on: ['workType'] });
  });

  it.each([
    ['needsSponsorship', 'refusesSponsorship', true, false],
    ['usPerson', 'needsUsPerson', false, true],
  ] as const)('%s', (key, flag, outValue, passValue) => {
    const r = role({ [flag]: true });
    expect(judge(r, { [key]: f(outValue) }).is).toBe('out');
    expect(judge(r, { [key]: f(passValue) }).is).toBe('fits');
    expect(judge(r, {})).toEqual({ is: 'depends', on: [key] });
    expect(judge(role(), { [key]: f(outValue) }).is).toBe('fits');
  });

  it('clearance', () => {
    const r = role({ needsClearance: true });
    expect(judge(r, { clearance: f('none') }).is).toBe('out');
    expect(judge(r, { clearance: f('held') }).is).toBe('fits');
    expect(judge(r, {})).toEqual({ is: 'depends', on: ['clearance'] });
    expect(judge(role(), { clearance: f('none') }).is).toBe('fits');
  });

  it('a known failure rules a role out whatever else is unknown; unknowns are listed in table order', () => {
    const r = role({
      level: 'director',
      needsClearance: true,
      needsUsPerson: true,
      workType: 'contract',
    });
    expect(judge(r, {})).toEqual({
      is: 'depends',
      on: ['level', 'workType', 'usPerson', 'clearance'],
    });
    expect(judge(r, { usPerson: f(false) }).is).toBe('out');
  });
});

describe('T-864 AC 3: the 412, 236, 533 and 598 example, from a seeded set', () => {
  const roles = exampleRoles();
  const count = (facts: StartFacts) => countRoles(roles, { ...FLOOR_150K, ...facts });

  it('before any answer', () => {
    const c = count({});
    expect(c.fits).toBe(412);
    expect(c.depends).toBe(236);
    expect(c.undecided).toEqual({ level: 171, needsSponsorship: 65 });
  });

  it('senior gives 533; no visa needed gives 598; a visa needed gives 533', () => {
    const senior = { level: f('senior' as const) };
    expect(count(senior).fits).toBe(533);
    expect(count({ ...senior, needsSponsorship: f(false) }).fits).toBe(598);
    expect(count({ ...senior, needsSponsorship: f(true) }).fits).toBe(533);
  });
});

describe('T-864 AC 3: an answer only moves the roles that depended on it', () => {
  const arbRole = fc.record({
    level: fc.constantFrom<StartRole['level']>(null, 'intern', ...START_LEVELS),
    payTopYearly: fc.constantFrom<number | null>(null, 100_000, 200_000),
    payCurrency: fc.constantFrom<string | null>(null, 'USD', 'EUR'),
    workType: fc.constantFrom<StartRole['workType']>(
      null,
      'permanent',
      'contract',
      'temporary',
      'internship',
    ),
    refusesSponsorship: fc.boolean(),
    needsUsPerson: fc.boolean(),
    needsClearance: fc.boolean(),
  });

  const ANSWERS = {
    needsSponsorship: (yes: boolean): StartFacts => ({ needsSponsorship: f(yes) }),
    usPerson: (yes: boolean): StartFacts => ({ usPerson: f(yes) }),
    clearance: (yes: boolean): StartFacts => ({ clearance: f(yes ? 'held' : 'none') }),
    level: (yes: boolean): StartFacts => ({ level: f(yes ? 'senior' : 'manager') }),
    workType: (yes: boolean): StartFacts => ({ workType: f(yes ? ['permanent'] : ['contract']) }),
  } as const;

  /** The after-verdict must follow from the before-verdict and the one fact answered. */
  function expectSettled(before: Verdict, after: Verdict, dep: DependFact): void {
    if (after.is === 'out') return;
    if (before.is === 'fits') expect(after.is).toBe('fits');
    if (before.is !== 'depends') return;
    const rest = before.on.filter((d) => d !== dep);
    expect(after).toEqual(rest.length === 0 ? { is: 'fits' } : { is: 'depends', on: rest });
  }

  it('answering fact X: roles that did not depend on X keep their verdict or are ruled out; roles that did are settled', async () => {
    await fc.assert(
      fc.property(
        arbRole,
        fc.constantFrom(...(Object.keys(ANSWERS) as (keyof typeof ANSWERS)[])),
        fc.boolean(),
        (r, dep, yes) => {
          expectSettled(judge(r, {}), judge(r, ANSWERS[dep](yes)), dep);
        },
      ),
    );
  });
});
