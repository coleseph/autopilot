/**
 * What a person's answer to "Where are you now?" does to the order of jobs (T-854 part 2). Pure and
 * deterministic: it only re-orders roles that were already found, with the kind each posting says it
 * is (early-career.ts). Nothing here reads age, and the graduation date is month and year the person
 * typed. A student sees internships and co-ops first, a recent graduate sees graduate programmes and
 * honest entry-level jobs first, and anyone else is left in the order they came. A posting that calls
 * itself entry level and asks for three years or more never leads.
 */
import type { CareerStage } from '@autopilot/contracts';
import type { EarlyCareerKind, EarlyCareerRead } from './early-career.js';

export interface StageAnswer {
  readonly stage: CareerStage;
  /** Month (1 to 12) and year the person finishes or finished; optional. */
  readonly graduation?: { readonly year: number; readonly month: number } | null;
}

export interface RoleForStage {
  readonly id: string;
  readonly read: EarlyCareerRead;
  /** A start year the posting names in its title or text (for example "2027 Graduate Programme"). */
  readonly startYear?: number | null;
}

/** How many months ago a person finished, counting from `now`; negative while still studying. */
export function monthsSinceGraduation(
  g: { readonly year: number; readonly month: number },
  now: Date,
): number {
  return (now.getUTCFullYear() - g.year) * 12 + (now.getUTCMonth() + 1 - g.month);
}

/** Kinds a stage prefers, best first. Other stages prefer none and keep their order. */
function preferred(a: StageAnswer, now: Date): readonly EarlyCareerKind[] {
  if (a.stage === 'student') {
    const left = a.graduation ? -monthsSinceGraduation(a.graduation, now) : null;
    // A student within a year of finishing also wants the programmes that start after graduation.
    return left !== null && left <= 12
      ? ['internship', 'co_op', 'graduate_program', 'entry_level']
      : ['internship', 'co_op', 'entry_level'];
  }
  if (a.stage === 'recent_graduate') return ['graduate_program', 'entry_level'];
  return [];
}

/**
 * The kinds search puts first for a person who chose this stage, best first, and nothing else: no
 * graduation date, no year, no guess (T-854, Opus condition 3). The same lists as `orderForStage`
 * uses for an answer without a graduation month; other stages prefer none.
 */
export function stagePreferredKinds(stage: CareerStage): readonly EarlyCareerKind[] {
  return preferred({ stage }, new Date(0));
}

function rank(a: StageAnswer, r: RoleForStage, now: Date): number {
  const order = preferred(a, now);
  const i = r.read.kind === null ? -1 : order.indexOf(r.read.kind);
  if (i < 0) return order.length + 1;
  if (r.read.askedTooMuch) return order.length;
  // A programme that names a start year far from the graduation year is a poorer fit than one that fits.
  const y = a.graduation?.year;
  if (r.startYear != null && y !== undefined && Math.abs(r.startYear - y) > 1)
    return order.length - 0.5;
  return i;
}

/** The ids in the order this person should see them; stable for equal ranks. */
export function orderForStage(a: StageAnswer, roles: readonly RoleForStage[], now: Date): string[] {
  if (preferred(a, now).length === 0) return roles.map((r) => r.id);
  return roles
    .map((r, at) => ({ id: r.id, at, rank: rank(a, r, now) }))
    .sort((x, y) => x.rank - y.rank || x.at - y.at)
    .map((x) => x.id);
}
