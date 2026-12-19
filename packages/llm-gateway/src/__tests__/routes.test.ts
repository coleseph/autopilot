import { describe, expect, it } from 'vitest';
import * as z from 'zod/v4';
import { ALLOWED_MODELS, costMicros, worstCaseMicros } from '../models.js';
import { promptFromText } from '../prompts.js';
import { defineLlmRoute, type LlmRouteSpec } from '../route.js';
import { ROUTING_TABLE, type RouteName } from '../routing.js';

const out = z.strictObject({ ok: z.boolean() });
const base: LlmRouteSpec<{ ok: boolean }> = {
  name: 'mapField',
  prompt: promptFromText('route-test', 'Map the field.'),
  fields: { label: { schema: z.string(), source: { column: 'jobs.title' } } },
  output: out,
  cache: 'none',
  injectionSet: 'extract-requirements.json',
};

describe('routing table (ADR-0008)', () => {
  it('uses only Sonnet 5.5 and Opus 5.5', () => {
    for (const entry of Object.values(ROUTING_TABLE)) {
      expect(ALLOWED_MODELS).toContain(entry.model);
    }
  });

  it('runs Opus only for the weekly strategy narrative and the offline eval judge', () => {
    const opus = (Object.keys(ROUTING_TABLE) as RouteName[]).filter(
      (n) => ROUTING_TABLE[n].model === 'claude-opus-5-5',
    );
    expect(opus).toEqual(['weeklyStrategyNarrative', 'gradeRubric']);
  });

  it('prices calls in whole micro-dollars, rounding up', () => {
    const usage = {
      inputTokens: 1_000,
      outputTokens: 100,
      cacheReadTokens: 5,
      cacheWriteTokens: 0,
    };
    expect(costMicros('claude-sonnet-5-5', usage)).toBe(2_000 + 1_000 + 1);
    expect(costMicros('claude-opus-5-5', usage)).toBe(4_000 + 2_000 + 1);
    expect(worstCaseMicros('claude-sonnet-5-5', 100, 10)).toBe(250 + 100);
  });
});

describe('defineLlmRoute', () => {
  it('takes model and effort from the routing table', () => {
    const route = defineLlmRoute(base);
    expect(route.model).toBe('claude-sonnet-5-5');
    expect(route.effort).toBe('low');
    expect(route.maxTokens).toBe(ROUTING_TABLE.mapField.maxTokens);
  });

  it('refuses a name outside the routing table', () => {
    expect(() => defineLlmRoute({ ...base, name: 'freestyle' as RouteName })).toThrow(
      /routing table/,
    );
  });

  it('refuses any cache for a route with an S2 input, column or derived', () => {
    const derived = {
      excerpt: {
        schema: z.string(),
        source: { derived: 'transient excerpt', cls: 'S2' as const, untrusted: true },
      },
    };
    for (const cache of ['per_user', 'shared'] as const) {
      expect(() => defineLlmRoute({ ...base, fields: derived, cache })).toThrow(/cache/);
      const column = { q: { schema: z.string(), source: { column: 'email_rules.query' } } };
      expect(() => defineLlmRoute({ ...base, fields: column, cache })).toThrow(/cache/);
    }
    expect(() => defineLlmRoute({ ...base, fields: derived, cache: 'per_user' })).toThrow(
      /never be cached/,
    );
    expect(defineLlmRoute({ ...base, fields: derived, cache: 'none' }).cache).toBe('none');
  });

  it('refuses a cross-user cache unless every input is S0 (S2, TM-LLM-05)', () => {
    const fields = { facts: { schema: z.string(), source: { column: 'experience_facts.text' } } };
    expect(() => defineLlmRoute({ ...base, fields, cache: 'shared' })).toThrow(/S0/);
    expect(() => defineLlmRoute({ ...base, fields, cache: 'per_user' })).not.toThrow();
    expect(() => defineLlmRoute({ ...base, cache: 'shared' })).not.toThrow();
  });

  it('requires an injection eval set when a field is untrusted (S3, TM-LLM-01)', () => {
    const rest: LlmRouteSpec<{ ok: boolean }> = { ...base };
    delete (rest as { injectionSet?: string }).injectionSet;
    expect(() => defineLlmRoute(rest)).toThrow(/injection eval set/);
  });

  it('appends the untrusted-text notice to the system prompt of untrusted routes', () => {
    expect(defineLlmRoute(base).system).toMatch(/<untrusted> blocks/);
  });

  it('refuses unknown columns, bad field names and maxTokens above the ceiling', () => {
    const unknown = { x: { schema: z.string(), source: { column: 'jobs.nope' } } };
    expect(() => defineLlmRoute({ ...base, fields: unknown })).toThrow(/unknown register column/);
    const badName = { 'bad-name': { schema: z.string(), source: { column: 'jobs.title' } } };
    expect(() => defineLlmRoute({ ...base, fields: badName })).toThrow(/invalid field name/);
    expect(() => defineLlmRoute({ ...base, maxTokens: 999_999 })).toThrow(/maxTokens/);
  });

  it('builds a strict input schema from the declared fields only', () => {
    const route = defineLlmRoute(base);
    expect(route.input.safeParse({ label: 'x' }).success).toBe(true);
    expect(route.input.safeParse({ label: 'x', extra: 1 }).success).toBe(false);
  });
});
