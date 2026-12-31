import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { SENSITIVE_FIELD_NAMES } from './generated/sensitive-fields';
import {
  START_FACT_CLASS,
  StartFacts,
  StartState,
  stageOf,
  yearlyPay,
  type StartFacts as Facts,
} from './start';

const ID = '3f0c8f5e-5d6b-4e0a-9c1a-0d9a6c2f1b11';
const said = { origin: 'said', confirmed: false } as const;

describe('T-864 AC 1: the start facts hold no S3 field', () => {
  it('a fact must have a class, and the class is never S3', () => {
    // @ts-expect-error S3 is not an accepted class
    const bad: Record<keyof Facts, 'S1' | 'S2'> = { ...START_FACT_CLASS, level: 'S3' };
    expect(bad.level).toBe('S3'); // only the type refuses it
    const missing = Object.fromEntries(
      Object.entries(START_FACT_CLASS).filter(([k]) => k !== 'clearance'),
    ) as Partial<typeof START_FACT_CLASS>;
    // @ts-expect-error a fact without a class does not compile
    const check: Record<keyof Facts, 'S1' | 'S2'> = missing;
    expect(check).toBeDefined();
  });

  it('every key of the schema has a class', () => {
    expect(Object.keys(StartFacts.shape).sort()).toEqual(Object.keys(START_FACT_CLASS).sort());
  });

  it('every string in the JSON schema is an enum, a constant or a uuid', () => {
    const schema = z.toJSONSchema(StartState) as unknown;
    const stringsWithoutLimit: string[] = [];
    const keys = new Set<string>();
    const walk = (node: unknown, path: string): void => {
      if (Array.isArray(node)) {
        node.forEach((n, i) => {
          walk(n, `${path}[${i}]`);
        });
        return;
      }
      if (node === null || typeof node !== 'object') return;
      const o = node as Record<string, unknown>;
      if (o.type === 'string' && !('enum' in o) && !('const' in o) && o.format !== 'uuid') {
        stringsWithoutLimit.push(path);
      }
      if (o.properties && typeof o.properties === 'object') {
        for (const k of Object.keys(o.properties)) keys.add(k);
      }
      for (const [k, v] of Object.entries(o)) walk(v, `${path}.${k}`);
    };
    walk(schema, '$');
    expect(stringsWithoutLimit).toEqual([]);
    const extra = /EXTRA = \[([^\]]*)\]/su.exec(
      readFileSync(new URL('../../../tools/ci/gen-s3-fields.py', import.meta.url), 'utf8'),
    );
    const s3 = new Set([
      ...SENSITIVE_FIELD_NAMES,
      ...[...(extra?.[1] ?? '').matchAll(/"([a-z_]+)"/gu)].map((m) => m[1] as string),
    ]);
    expect(s3.size).toBeGreaterThan(10);
    expect([...keys].filter((k) => s3.has(k.toLowerCase()))).toEqual([]);
  });
});

describe('T-864 facts and state', () => {
  it('refuses unknown keys, free text and repeats', () => {
    expect(StartFacts.safeParse({ disability: { ...said, value: true } }).success).toBe(false);
    expect(StartFacts.safeParse({ titles: { ...said, value: ['teacher'] } }).success).toBe(false);
    expect(StartFacts.safeParse({ titles: { ...said, value: [ID, ID] } }).success).toBe(false);
    expect(
      StartFacts.safeParse({ workType: { ...said, value: ['contract', 'contract'] } }).success,
    ).toBe(false);
    expect(StartFacts.safeParse({ titles: { ...said, value: [ID] } }).success).toBe(true);
  });

  it('bounds pay and converts an hourly figure at 2,080 hours', () => {
    const pay = (amount: number, period: 'year' | 'hour') => ({
      lowestPay: { ...said, value: { amount, period, currency: 'USD' } },
    });
    expect(StartFacts.safeParse(pay(5_000_000, 'year')).success).toBe(true);
    expect(StartFacts.safeParse(pay(5_000_001, 'year')).success).toBe(false);
    expect(StartFacts.safeParse(pay(2_501, 'hour')).success).toBe(false);
    expect(yearlyPay({ amount: 50, period: 'hour', currency: 'USD' })).toBe(104_000);
  });

  it('a state that does not parse is no state', () => {
    expect(
      StartState.safeParse({ v: 2, facts: {}, asked: [], skipped: [], declined: [] }).success,
    ).toBe(false);
  });

  it('states are ISO codes of the 50 states and DC, five at most, with no repeat; old states have none', () => {
    const where = (states: unknown) =>
      StartFacts.safeParse({
        where: { ...said, value: { modes: ['remote'], places: [], states } },
      });
    expect(where(['US-TX', 'US-DC']).success).toBe(true);
    expect(where(['US-ZZ']).success).toBe(false);
    expect(where(['TX']).success).toBe(false);
    expect(where(['US-TX', 'US-TX']).success).toBe(false);
    expect(where(['US-TX', 'US-CA', 'US-NY', 'US-WA', 'US-OR', 'US-FL']).success).toBe(false);
    const old = StartFacts.parse({ where: { ...said, value: { modes: ['remote'], places: [] } } });
    expect(old.where?.value.states).toEqual([]);
  });

  it('stages go titles, place, count', () => {
    const where = {
      ...said,
      value: { modes: ['remote'], places: [], states: [] },
    } as Facts['where'];
    expect(stageOf({})).toBe('needs_titles');
    expect(stageOf({ titles: { ...said, value: [ID] } })).toBe('needs_where');
    expect(stageOf({ titles: { ...said, value: [ID] }, where })).toBe('can_count');
  });
});
