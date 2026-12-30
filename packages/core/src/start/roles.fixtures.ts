/** Test support for T-864: role builders, a brute-force count, and the doc 21 section 4 example. */
import {
  DEPEND_FACTS,
  type FactSet,
  type StartCounts,
  type StartFacts,
} from '@autopilot/contracts';
import { judge, type StartRole } from './table.js';

export const BASE_ROLE: StartRole = {
  level: null,
  payTopYearly: null,
  payCurrency: null,
  workType: null,
  refusesSponsorship: false,
  needsUsPerson: false,
  needsClearance: false,
};

export const role = (over: Partial<StartRole> = {}): StartRole => ({ ...BASE_ROLE, ...over });

/** The count T-865 will run in SQL, done role by role. Each number stops at 10,000 in the caller. */
export function countRoles(
  roles: readonly StartRole[],
  facts: StartFacts,
): Pick<StartCounts, 'fits' | 'depends' | 'undecided'> {
  let fits = 0;
  let depends = 0;
  const undecided: Partial<Record<FactSet, number>> = {};
  for (const r of roles) {
    const v = judge(r, facts);
    if (v.is === 'fits') fits += 1;
    if (v.is === 'depends') {
      depends += 1;
      if (v.on.length <= 2) {
        const key = [...v.on]
          .sort((a, b) => DEPEND_FACTS.indexOf(a) - DEPEND_FACTS.indexOf(b))
          .join('+') as FactSet;
        undecided[key] = (undecided[key] ?? 0) + 1;
      }
    }
  }
  return { fits, depends, undecided };
}

const many = (n: number, r: StartRole): StartRole[] => Array.from({ length: n }, () => r);

/** "Backend engineer, remote, $150k or more": every role passes title, place and pay except E. */
export function exampleRoles(): StartRole[] {
  return [
    ...many(190, role({ level: 'mid' })),
    ...many(180, role({ level: 'senior' })),
    ...many(42, role()),
    ...many(121, role({ level: 'staff' })),
    ...many(30, role({ level: 'junior' })),
    ...many(12, role({ level: 'principal' })),
    ...many(8, role({ level: 'manager' })),
    ...many(30, role({ level: 'mid', refusesSponsorship: true })),
    ...many(35, role({ level: 'senior', refusesSponsorship: true })),
    // 40 senior roles that top out at $140,000: out for a $150,000 floor.
    ...many(40, role({ level: 'senior', payTopYearly: 140_000, payCurrency: 'USD' })),
  ];
}
