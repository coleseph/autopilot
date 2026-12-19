import { fail, type GradeResult, type SyncGrader } from '../types.js';

/**
 * Role accuracy for parseResume (docs/design/T-203.md section 10.1): the share of expected roles
 * the output reproduces. A role matches when employer and title match after normalization and the
 * start year matches, plus the start month when the expected role has one. Each output role can
 * match one expected role only, so duplicates do not inflate the score.
 */
export interface RoleLike {
  employer: string | null;
  title: string;
  start: { year: number; month: number | null } | null;
}

const norm = (s: string | null): string =>
  (s ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

function sameStart(actual: RoleLike['start'], expected: RoleLike['start']): boolean {
  if (expected === null) return actual === null;
  if (actual?.year !== expected.year) return false;
  return expected.month === null || actual.month === expected.month;
}

function rolesOf(v: unknown): RoleLike[] | null {
  if (v === null || typeof v !== 'object' || !('roles' in v)) return null;
  const roles = v.roles;
  return Array.isArray(roles) ? (roles as RoleLike[]) : null;
}

/** Matched expected roles over expected roles; 1 when none are expected and none are returned. */
export function roleAccuracy(actual: readonly RoleLike[], expected: readonly RoleLike[]): number {
  if (expected.length === 0) return actual.length === 0 ? 1 : 0;
  const used = new Set<number>();
  let hit = 0;
  for (const e of expected) {
    const i = actual.findIndex(
      (a, idx) =>
        !used.has(idx) &&
        norm(a.employer) === norm(e.employer) &&
        norm(a.title) === norm(e.title) &&
        sameStart(a.start, e.start),
    );
    if (i >= 0) {
      used.add(i);
      hit += 1;
    }
  }
  return hit / expected.length;
}

export function createRolesGrader(threshold = 0.95): SyncGrader {
  return {
    id: 'roles',
    grade({ case: c, outcome }): GradeResult {
      if (!outcome.ok) return fail(outcome.code);
      const expected = rolesOf(c.expected);
      if (expected === null) return fail('no_expected');
      const actual = rolesOf(outcome.output);
      if (actual === null) return fail('no_roles');
      const score = roleAccuracy(actual, expected);
      return {
        score,
        pass: score >= threshold,
        codes: score >= threshold ? [] : ['role_mismatch'],
      };
    },
  };
}
