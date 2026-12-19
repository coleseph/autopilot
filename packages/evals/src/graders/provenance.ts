import { fail, pass, type FactRef, type SyncGrader } from '../types.js';

/**
 * Stand-in for packages/core/provenance until it lands (CLAUDE.md: every generated claim carries fact ids).
 * Walks the output: every object with a `factIds` key must list at least one id, and every id must be
 * in the case's fact bank. Replace `check` with the core validator when it exists.
 */
export type ProvenanceCheck = (output: unknown, facts: readonly FactRef[]) => string[];

export const checkFactIds: ProvenanceCheck = (output, facts) => {
  const known = new Set(facts.map((f) => f.id));
  const codes: string[] = [];
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) {
      v.forEach(walk);
      return;
    }
    if (v === null || typeof v !== 'object') return;
    const o = v as Record<string, unknown>;
    if ('factIds' in o) {
      const ids = o['factIds'];
      if (!Array.isArray(ids) || ids.length === 0) codes.push('fact_missing');
      else
        for (const id of ids)
          if (typeof id !== 'string' || !known.has(id)) codes.push('fact_unknown');
    }
    Object.values(o).forEach(walk);
  };
  walk(output);
  return [...new Set(codes)];
};

export function createProvenanceGrader(check: ProvenanceCheck = checkFactIds): SyncGrader {
  return {
    id: 'provenance',
    grade({ case: c, outcome }) {
      if (!outcome.ok) return fail(outcome.code);
      const codes = check(outcome.output, c.facts ?? []);
      return codes.length === 0 ? pass() : fail(...codes);
    },
  };
}
