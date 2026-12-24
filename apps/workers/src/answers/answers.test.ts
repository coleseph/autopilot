/**
 * T-404 worker: composeFreeText and prepareAnswers behind the real gateway with a scripted
 * transport. Covers AC 1 layer 3 (a risky intent makes zero gateway calls), AC 2 (a ready composed
 * answer carries fact ids), retry with issue codes only, and a needs-you suggestion on failure.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { allowAllConsent } from '@autopilot/llm-gateway/testing';
import {
  RiskyComposeError,
  type CitableFact,
  type PostingContext,
  type SourceRole,
} from '@autopilot/core';
import type { ApplicationAnswerRow, RaiseFieldItem } from '@autopilot/db';
import {
  createGateway,
  createMemoryLedger,
  type TransportRequest,
  type TransportResponse,
} from '@autopilot/llm-gateway';
import { describe, expect, it as vitestIt } from 'vitest';
import { composeFreeText, type ComposeInput } from './compose.js';
import { prepareAnswers, type PrepContext, type PrepField } from './prepare.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const F1 = '11111111-1111-4111-8111-111111111111';
const FACTS: CitableFact[] = [
  {
    id: F1,
    itemId: 'r1',
    text: 'Reduced p95 latency by 40% by moving hot reads to a Redis cache',
    tools: ['Redis'],
  },
];
const POSTING: PostingContext = {
  company: 'Globex',
  title: 'Backend Engineer',
  summary: 'Globex builds payments infrastructure.',
  terms: [],
};
const ROLES: SourceRole[] = [
  {
    id: 'r1',
    title: 'Engineer',
    employer: 'Acme',
    startDate: '2020-01-01',
    endDate: null,
    isCurrent: true,
  },
];

const GOOD = {
  sentences: [
    { text: 'I reduced p95 latency by 40% with a Redis cache.', kind: 'experience', factIds: [F1] },
    { text: 'Globex builds payments infrastructure.', kind: 'context', factIds: [] },
  ],
  declined: null,
};
const INVENTED = {
  sentences: [
    { text: 'I reduced p95 latency by 90% with a Redis cache.', kind: 'experience', factIds: [F1] },
  ],
  declined: null,
};

function scripted(replies: unknown[]) {
  const requests: TransportRequest[] = [];
  const transport = {
    kind: 'replay' as const,
    requests,
    send(req: TransportRequest): Promise<TransportResponse> {
      requests.push(req);
      const body = replies[Math.min(requests.length - 1, replies.length - 1)];
      return Promise.resolve({
        text: JSON.stringify(body),
        stopReason: 'end_turn',
        refusalCategory: null,
        usage: { inputTokens: 500, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 },
      });
    },
  };
  return {
    transport,
    requests,
    gateway: createGateway({ consent: allowAllConsent(), transport, ledger: createMemoryLedger() }),
  };
}

const input = (over: Partial<ComposeInput> = {}): ComposeInput => ({
  userId: 'u1',
  intent: { key: 'why_this_role', risk: 'standard', sensitivity: 'S1' },
  questionText: 'Why do you want to work here?',
  facts: FACTS,
  posting: POSTING,
  voice: { styleHints: [], bannedPhrases: [] },
  limit: { maxChars: 600, targetChars: 480 },
  ...over,
});

describe('composeFreeText', () => {
  it('returns a ready answer with the cited fact ids (AC 2)', async () => {
    const s = scripted([GOOD]);
    const out = await composeFreeText({ gateway: s.gateway }, input());
    expect(out.kind).toBe('ready');
    if (out.kind === 'ready') {
      expect(out.factIds).toEqual([F1]);
      expect(out.text).toContain('Redis');
      expect(out.attempts).toBe(1);
    }
  });

  it('never calls the gateway for a risky, S3 or non-composable intent (AC 1, layer 3)', async () => {
    const s = scripted([GOOD]);
    for (const intent of [
      { key: 'eeo_gender', risk: 'risky', sensitivity: 'S3' },
      { key: 'criminal_history', risk: 'risky', sensitivity: 'S3' },
      { key: 'work_authorization', risk: 'risky', sensitivity: 'S2' },
      { key: 'why_this_role', risk: 'risky', sensitivity: 'S1' },
      { key: 'years_experience', risk: 'standard', sensitivity: 'S1' },
    ])
      await expect(composeFreeText({ gateway: s.gateway }, input({ intent }))).rejects.toThrow(
        RiskyComposeError,
      );
    expect(s.requests).toHaveLength(0);
  });

  it('retries once with issue codes only, then succeeds', async () => {
    const s = scripted([INVENTED, GOOD]);
    const out = await composeFreeText({ gateway: s.gateway }, input());
    expect(out.kind).toBe('ready');
    expect(s.requests).toHaveLength(2);
    const second = s.requests[1]?.user ?? '';
    expect(second).toContain('invented_number');
    // The rejected sentence never re-enters the prompt.
    expect(second).not.toContain('90%');
  });

  it('goes to needs-you after two failures, with the passing sentences as a suggestion', async () => {
    const mixed = {
      sentences: [
        {
          text: 'I reduced p95 latency by 40% by moving hot reads to a Redis cache.',
          kind: 'experience',
          factIds: [F1],
        },
        {
          text: 'I reduced p95 latency by 90% with a Redis cache.',
          kind: 'experience',
          factIds: [F1],
        },
      ],
      declined: null,
    };
    // A limit so tight that nothing fits makes every attempt fail, and the passing text is kept.
    const s = scripted([mixed]);
    const out = await composeFreeText(
      { gateway: s.gateway },
      input({ limit: { maxChars: 50, targetChars: 40 } }),
    );
    expect(out.kind).toBe('needs_you');
    if (out.kind === 'needs_you') {
      expect(out.reason).toBe('compose_failed');
      expect(out.attempts).toBe(2);
      expect(out.suggestion?.factIds).toEqual([F1]);
    }
  });

  it('a model that declines stops after one call', async () => {
    const s = scripted([
      {
        sentences: [{ text: 'Not enough information.', kind: 'context', factIds: [] }],
        declined: 'insufficient_facts',
      },
    ]);
    const out = await composeFreeText({ gateway: s.gateway }, input());
    expect(out.kind).toBe('needs_you');
    expect(s.requests).toHaveLength(1);
  });

  it('with no facts it makes no call', async () => {
    const s = scripted([GOOD]);
    const out = await composeFreeText({ gateway: s.gateway }, input({ facts: [] }));
    expect(out.kind).toBe('needs_you');
    expect(s.requests).toHaveLength(0);
  });
});

const CTX: PrepContext = {
  roles: ROLES,
  facts: FACTS,
  userSkills: ['Python'],
  posting: POSTING,
  voice: { styleHints: [], bannedPhrases: [] },
  today: new Date('2026-06-01T00:00:00Z'),
};
const std = (key: string, over: object = {}) => ({
  key,
  rule: 'profile_overridable' as const,
  risk: 'standard' as const,
  sensitivity: 'S1' as const,
  reuse: 'global' as const,
  ...over,
});
const field = (signature: string, questionText: string, over: object = {}) => ({
  signature,
  type: 'text' as const,
  required: true,
  questionText,
  ...over,
});

describe('prepareAnswers', () => {
  it('stores references, derives, composes and flags the rest, one row per field', async () => {
    const s = scripted([GOOD]);
    const rows: ApplicationAnswerRow[] = [];
    const fields: PrepField[] = [
      {
        field: field('s-email', 'Email'),
        intent: std('email', { rule: 'account_only' }),
        resolver: { account: { ref: 'account:email' } },
        normalizedQuestion: 'email',
      },
      {
        field: field('s-years', 'Years of experience?'),
        intent: std('years_experience'),
        resolver: {},
        normalizedQuestion: 'years of experience',
      },
      {
        field: field('s-why', 'Why this role?', { type: 'long_text' }),
        intent: std('why_this_role'),
        resolver: {},
        normalizedQuestion: 'why this role',
      },
      {
        field: field('s-gender', 'Gender', { type: 'single_select', options: ['Male', 'Female'] }),
        intent: std('eeo_gender', { risk: 'risky', sensitivity: 'S3', rule: 'account_only' }),
        resolver: {},
        normalizedQuestion: 'gender',
      },
      {
        field: field('s-unknown', 'Favourite colour?'),
        intent: null,
        resolver: {},
        normalizedQuestion: 'favourite colour',
      },
    ];
    const raised: RaiseFieldItem[] = [];
    const summary = await prepareAnswers(
      {
        gateway: s.gateway,
        save: (r) => Promise.resolve(void rows.push(r)),
        raise: (i) => Promise.resolve(void raised.push(i)),
      },
      { userId: 'u1', applicationId: 'a1', trace: testTraceOrigin(), fields, ctx: CTX },
    );
    expect(summary).toEqual({
      fields: 5,
      stored: 1,
      derived: 1,
      composed: 1,
      needsYou: 2,
      skipped: 0,
    });
    const by = (sig: string) => rows.find((r) => r.fieldSignature === sig);
    expect(by('s-email')).toMatchObject({
      decision: 'stored',
      status: 'ready',
      answerRef: 'account:email',
      value: null,
    });
    expect(by('s-years')).toMatchObject({ decision: 'derive', status: 'ready', value: '6' });
    expect(by('s-why')).toMatchObject({ decision: 'compose_text', status: 'ready', factIds: [F1] });
    // The S3 field is a needs-you item and its question never reached the model.
    expect(by('s-gender')).toMatchObject({
      decision: 'needs_you',
      status: 'needs_you',
      value: null,
    });
    expect(s.requests).toHaveLength(1);
    expect(s.requests.some((r) => r.user.includes('Gender'))).toBe(false);
    expect(by('s-unknown')).toMatchObject({ status: 'needs_you' });
    // T-410: each needs-you field becomes a queue item with its question and options.
    expect(raised.map((i) => [i.fieldSignature, i.reason, i.options])).toEqual([
      ['s-gender', expect.any(String), ['Male', 'Female']],
      ['s-unknown', 'unknown_question', []],
    ]);
    expect(raised[1]).toMatchObject({
      questionText: 'Favourite colour?',
      normalizedQuestion: 'favourite colour',
      intentKey: null,
    });
  });
});
