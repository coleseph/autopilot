import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { routeTable as table } from '../index';
import type { RouteContract } from '../route';

const routeTable: readonly RouteContract[] = table;

/** Keys of an object schema and of every object nested in it (through optional, nullable, arrays). */
function keysOf(schema: z.ZodType, prefix = ''): string[] {
  let s: z.ZodType = schema;
  for (;;) {
    if (s instanceof z.ZodOptional || s instanceof z.ZodNullable || s instanceof z.ZodDefault)
      s = s.unwrap() as z.ZodType;
    else if (s instanceof z.ZodArray) s = s.element as z.ZodType;
    else break;
  }
  if (!(s instanceof z.ZodObject)) return [];
  return Object.entries(s.shape as Record<string, z.ZodType>).flatMap(([k, v]) => [
    `${prefix}${k}`,
    ...keysOf(v, `${prefix}${k}.`),
  ]);
}

/** Profile caps are user preferences: stored, but always clamped by the plan at enforcement. */
const ALLOWED = new Set(['dailyCap', 'weeklyCap']);
const PLAN_LIKE = /(^|\.)(plan[A-Za-z]*|entitlement[A-Za-z]*|[A-Za-z]*Cap|catalogVersion)$/;

describe('TM-BIL-02: no request can carry a plan or an entitlement', () => {
  it('request bodies and queries have no plan, entitlement or cap keys (except clamped profile caps)', () => {
    const offenders: string[] = [];
    for (const c of routeTable) {
      for (const part of [c.body, c.query, c.params]) {
        if (part === undefined) continue;
        for (const key of keysOf(part))
          if (PLAN_LIKE.test(key) && !ALLOWED.has(key)) offenders.push(`${c.id}: ${key}`);
      }
    }
    expect(offenders).toEqual([]);
    // The walker does see nested keys: profile bodies carry the (clamped) caps.
    const seen = routeTable.flatMap((c) => (c.body ? keysOf(c.body) : []));
    expect(seen).toContain('dailyCap');
  });
});
