/** Test helpers: a scriptable transport and a tiny route over public job text. */
import * as z from 'zod/v4';
import type { TokenUsage } from '../models.js';
import { promptFromText } from '../prompts.js';
import { defineLlmRoute } from '../route.js';
import type { ModelTransport, TransportRequest, TransportResponse } from '../transport.js';

export const USAGE: TokenUsage = {
  inputTokens: 1_000,
  outputTokens: 200,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
};

export function reply(value: unknown, over: Partial<TransportResponse> = {}): TransportResponse {
  return {
    text: JSON.stringify(value),
    stopReason: 'end_turn',
    refusalCategory: null,
    usage: USAGE,
    ...over,
  };
}

export interface FakeTransport extends ModelTransport {
  readonly requests: TransportRequest[];
}

export function fakeTransport(
  respond: (req: TransportRequest) => TransportResponse | Promise<TransportResponse>,
): FakeTransport {
  const requests: TransportRequest[] = [];
  return {
    kind: 'replay',
    requests,
    async send(req) {
      requests.push(req);
      return respond(req);
    },
  };
}

export const Knockouts = z.strictObject({ knockouts: z.array(z.string()) });

/** All-S0 route reading untrusted job text, shared cache. */
export const publicRoute = defineLlmRoute({
  name: 'extractKnockouts',
  prompt: promptFromText('test-knockouts', 'List knockout requirements.'),
  fields: {
    description: { schema: z.string(), source: { column: 'jobs.description_text' } },
  },
  output: Knockouts,
  cache: 'shared',
  injectionSet: 'extract-requirements.json',
});

/** Route with an S1 user field, per-user cache. */
export const userRoute = defineLlmRoute({
  name: 'answerFreeText',
  prompt: promptFromText('test-answer', 'Answer the question from the facts.'),
  fields: {
    question: {
      schema: z.string(),
      source: { derived: 'normalized form question', cls: 'S0', untrusted: true },
    },
    facts: { schema: z.array(z.string()), source: { column: 'experience_facts.text' } },
  },
  output: z.strictObject({ answer: z.string() }),
  cache: 'per_user',
  injectionSet: 'extract-requirements.json',
});

export const USER_A = '0190f000-0000-7000-8000-00000000000a';
export const USER_B = '0190f000-0000-7000-8000-00000000000b';
