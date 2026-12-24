/**
 * The scripted transport and responders (T-728 D12 amendment), run through the real gateway so
 * output schemas, the ledger and the provenance validator all apply as they do to a model.
 */
import { allowAllConsent } from '@autopilot/llm-gateway/testing';
import {
  assembleTailoredResume,
  findResumeName,
  GLOBAL_BANNED_PHRASES,
  redactForModel,
  selectFacts,
  toTailorRouteInput,
  validateProposal,
  type CitableFact,
  type ProvenanceContext,
  type SourceRole,
} from '@autopilot/core';
import {
  createGateway,
  createMemoryLedger,
  isLlmError,
  parseResume,
  tailorResume,
  type TransportRequest,
} from '@autopilot/llm-gateway';
import { describe, expect, it as vitestIt } from 'vitest';
import { createScriptedTransport, createSystemTestTransport, RESPONDERS } from '../src/index.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const USER = '0190f000-0000-7000-8000-00000000000a';
const RESUME = [
  'Avery Example',
  'Senior Software Engineer, Initech, March 2019 - Present',
  '- Cut p95 latency by 40% across 12 services',
  '- Migrated billing to TypeScript and Postgres',
  '- Mentored 3 engineers through promotion',
  'Software Engineer, Globex, 2016 - 2019',
  '- Built the payments API in Go',
].join('\n');

const request = (route: string, input?: Record<string, unknown>): TransportRequest => ({
  route,
  model: 'claude-sonnet-5-5',
  effort: 'low',
  maxTokens: 100,
  system: '',
  user: '',
  outputJsonSchema: {},
  fixtureKey: '0'.repeat(24),
  promptVersion: 'v1',
  ...(input === undefined ? {} : { input }),
});

describe('scripted transport', () => {
  it('fails a route with no responder with a typed error naming the route', async () => {
    const err: unknown = await createScriptedTransport({})
      .send(request('coverLetter', {}))
      .catch((e: unknown) => e);
    expect(isLlmError(err, 'replay_miss')).toBe(true);
    expect(String(err)).toContain('coverLetter');
  });

  it('refuses a request that carries no input', async () => {
    const err: unknown = await createSystemTestTransport()
      .send(request('parseResume'))
      .catch((e: unknown) => e);
    expect(isLlmError(err, 'replay_miss')).toBe(true);
  });

  it('gives the responder a frozen copy and reports zero usage', async () => {
    let seen: unknown;
    const t = createScriptedTransport({
      answerFreeText: (input) => {
        seen = input;
        expect(() => {
          (input as Record<string, unknown>)['x'] = 1;
        }).toThrow();
        return { answer: 'ok' };
      },
    });
    const original = { question: 'q', facts: ['a'] };
    const res = await t.send(request('answerFreeText', original));
    expect(seen).toEqual(original);
    expect(seen).not.toBe(original);
    expect(t.kind).toBe('scripted');
    expect(res.usage).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    });
  });

  it('ignores responders inherited from the prototype', async () => {
    const err: unknown = await createScriptedTransport({})
      .send(request('toString', {}))
      .catch((e: unknown) => e);
    expect(isLlmError(err, 'replay_miss')).toBe(true);
  });
});

describe('parseResume responder', () => {
  it('produces a proposal the import validator keeps whole, at zero cost', async () => {
    const ledger = createMemoryLedger();
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: createSystemTestTransport(),
      ledger,
    });
    const red = redactForModel(RESUME, findResumeName(RESUME)?.span);
    const res = await gateway.run(parseResume, { userId: USER }, { resume: red.text });
    const valid = validateProposal(res.output, red, RESUME);
    expect(valid.roles.map((r) => r.title)).toEqual([
      'Senior Software Engineer',
      'Software Engineer',
    ]);
    expect(valid.stats).toMatchObject({ facts: 4, factsDropped: 0, rolesDropped: 0 });
    expect(res.costUsdMicros).toBe(0);
    expect(ledger.rows[0]).toMatchObject({ transport: 'scripted', costUsdMicros: 0 });
  });

  it('stays linear on hostile lines (no whole-line regular expressions)', () => {
    const hostile = [
      `a,${' '.repeat(50_000)}x`,
      `- ${'0'.repeat(50_000)}%`,
      `${'a,'.repeat(20_000)}2019 - 2020`,
    ].join('\n');
    const started = performance.now();
    const out = RESPONDERS['parseResume']?.({ resume: hostile });
    expect(performance.now() - started).toBeLessThan(500);
    expect(out).toMatchObject({ roles: [] });
  });

  it('reads percentages and en-dash ranges', () => {
    const out = RESPONDERS['parseResume']?.({
      resume: 'Engineer, Initech, Jan 2020 – 2022\n- Cut cost by 12.5% in a year',
    }) as { roles: { end: unknown; facts: { metric: unknown }[] }[] };
    expect(out.roles[0]?.end).toEqual({ year: 2022, month: null });
    expect(out.roles[0]?.facts[0]?.metric).toEqual({ value: 12.5, unit: '%' });
  });

  it('is deterministic', () => {
    const input = { resume: RESUME };
    expect(RESPONDERS['parseResume']?.(input)).toEqual(RESPONDERS['parseResume']?.(input));
  });
});

describe('a responder that invents a claim', () => {
  const ROLE: SourceRole = {
    id: '0190f000-0000-7000-8000-0000000000a1',
    title: 'Senior Software Engineer',
    employer: 'Initech',
    startDate: '2019-03-01',
    endDate: null,
    isCurrent: true,
  };
  const FACT: CitableFact = {
    id: '0190f000-0000-7000-8000-0000000000b1',
    itemId: ROLE.id,
    text: 'Cut p95 latency by 40% across 12 services',
    metricValue: 40,
    tools: [],
  };

  it('is rejected by the provenance validator, as a model would be', async () => {
    const invent = createScriptedTransport({
      tailorResume: () => ({
        summary: null,
        sections: [
          {
            roleId: ROLE.id,
            bullets: [{ text: 'Led a team of 50 engineers at Google', factIds: [FACT.id] }],
          },
        ],
        skills: ['Kubernetes'],
      }),
    });
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: invent,
      ledger: createMemoryLedger(),
    });
    const ctx: ProvenanceContext = {
      facts: [FACT],
      roles: [ROLE],
      userSkills: [],
      postingTerms: ['Kubernetes'],
      bannedPhrases: GLOBAL_BANNED_PHRASES,
    };
    const selection = selectFacts([FACT], [ROLE], ctx.postingTerms);
    const input = toTailorRouteInput(
      selection,
      [],
      { title: 'Engineer', company: 'Acme', terms: ['Kubernetes'] },
      { styleHints: [], bannedPhrases: [] },
    );
    const res = await gateway.run(tailorResume, { userId: USER }, input);
    const out = assembleTailoredResume(res.output, selection, ctx);
    const text = JSON.stringify(out.doc);
    expect(text).not.toContain('Google');
    expect(text).not.toContain('Kubernetes');
    expect(out.dropped).toBeGreaterThan(0);
    expect(out.factIds).toEqual([FACT.id]);
  });
});
