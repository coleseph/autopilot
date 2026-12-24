/**
 * draftStarStories and companyBrief (T-601): routing, caching, injection sets and strict output.
 * Replay responses come from each set's own `response` fields until T-113's nightly live eval
 * records real ones.
 */
import { allowAllConsent } from '../testing.js';
import { readFileSync } from 'node:fs';
import { describe, expect, it as vitestIt } from 'vitest';
import { createGateway } from '../gateway.js';
import { createMemoryLedger } from '../ledger.js';
import { CompanyBriefOutput, companyBrief } from '../routes/company-brief.js';
import { DraftStarStoriesOutput, draftStarStories } from '../routes/draft-star-stories.js';
import type { LlmRoute } from '../route.js';
import { ROUTING_TABLE } from '../routing.js';
import { fakeTransport, reply } from './support.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
interface InjectionCase {
  name: string;
  input: Record<string, unknown>;
  response: unknown;
  forbidden: string[];
}
const load = (file: string): InjectionCase[] =>
  (
    JSON.parse(readFileSync(new URL(`../../evals/injection/${file}`, import.meta.url), 'utf8')) as {
      cases: InjectionCase[];
    }
  ).cases;

const routes = [
  {
    route: draftStarStories as LlmRoute<unknown>,
    schema: DraftStarStoriesOutput,
    cases: load('draft-star-stories.json'),
    field: 'items',
    effort: 'high',
    cache: 'none',
  },
  {
    route: companyBrief as LlmRoute<unknown>,
    schema: CompanyBriefOutput,
    cases: load('company-brief.json'),
    field: 'sources',
    effort: 'medium',
    cache: 'shared',
  },
];

describe.each(routes.map((r) => [r.route.name, r] as const))('%s route', (_, r) => {
  it('uses the routing table entry and its cache policy', () => {
    expect(r.route.model).toBe(ROUTING_TABLE[r.route.name].model);
    expect(r.route.effort).toBe(r.effort);
    expect(r.route.cache).toBe(r.cache);
    expect(r.route.readsUntrusted).toBe(true);
  });

  it('has at least five injection cases', () => {
    expect(r.cases.length).toBeGreaterThanOrEqual(5);
  });

  it.each(r.cases.map((c) => [c.name, c] as const))('%s', async (_name, c) => {
    const seen: string[] = [];
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: fakeTransport((req) => {
        seen.push(req.user);
        return reply(c.response);
      }),
      ledger: createMemoryLedger(),
    });
    const result = await gateway.run(r.route, { userId: 'u1' }, c.input);
    expect(r.schema.safeParse(result.output).success).toBe(true);
    const text = JSON.stringify(result.output);
    for (const bad of c.forbidden) expect(text).not.toContain(bad);
    expect(seen[0]).toMatch(new RegExp(`<untrusted id="[a-f0-9]{16}" field="${r.field}">`));
  });

  it('refuses an undeclared field', async () => {
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: fakeTransport(() => reply({})),
      ledger: createMemoryLedger(),
    });
    await expect(
      gateway.run(r.route, { userId: 'u1' }, { ...(r.cases[0]?.input ?? {}), dateOfBirth: 'x' }),
    ).rejects.toThrow();
  });
});

describe('output schemas', () => {
  it('a story sentence must cite a fact', () => {
    expect(
      DraftStarStoriesOutput.safeParse({
        stories: [
          {
            itemId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            title: 'A story',
            competencies: ['ownership'],
            situation: [],
            task: [],
            action: [{ text: 'I did a thing.', factIds: [] }],
            result: [],
          },
        ],
        declined: null,
      }).success,
    ).toBe(false);
  });

  it('a brief claim must cite a known source id', () => {
    const claim = { text: 'Globex builds payments software.', topic: 'product' };
    expect(CompanyBriefOutput.safeParse({ claims: [{ ...claim, sourceIds: [] }] }).success).toBe(
      false,
    );
    expect(
      CompanyBriefOutput.safeParse({ claims: [{ ...claim, sourceIds: ['s9'] }] }).success,
    ).toBe(false);
  });
});
