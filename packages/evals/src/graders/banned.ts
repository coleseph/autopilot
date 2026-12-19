import { findBannedPhrases, GLOBAL_BANNED_PHRASES } from '@autopilot/core';
import { fail, pass, type SyncGrader } from '../types.js';

export const EVAL_BANNED: readonly string[] = [
  'as an ai',
  'i hope this email finds you well',
  'rockstar',
  'ninja',
  'world-class',
  'best-in-class',
];

function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => strings(x, out));
  else if (v !== null && typeof v === 'object') Object.values(v).forEach((x) => strings(x, out));
  return out;
}

/** Any banned phrase in any generated string scores 0. Codes name the phrase, never the surrounding text. */
export function createBannedGrader(routePhrases: readonly string[] = []): SyncGrader {
  const phrases = [...new Set([...GLOBAL_BANNED_PHRASES, ...EVAL_BANNED, ...routePhrases])];
  return {
    id: 'banned',
    grade({ outcome }) {
      if (!outcome.ok) return fail(outcome.code);
      const hits = findBannedPhrases(strings(outcome.output).join('\n'), phrases);
      return hits.length === 0 ? pass() : fail(...hits.map((h) => `banned:${h}`));
    },
  };
}
