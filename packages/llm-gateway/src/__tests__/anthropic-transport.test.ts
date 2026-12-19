/** The live transport's request shape, checked against a stub client (no network). */
import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { createAnthropicTransport } from '../anthropic-transport.js';
import type { TransportRequest } from '../transport.js';

const request: TransportRequest = {
  route: 'extractKnockouts',
  model: 'claude-sonnet-5-5',
  effort: 'low',
  maxTokens: 2_000,
  system: 'SYSTEM',
  user: 'USER',
  outputJsonSchema: { type: 'object', properties: {}, additionalProperties: false },
  fixtureKey: 'a'.repeat(24),
  promptVersion: 'p@1',
};

function stubClient(message: Partial<Anthropic.Message>) {
  const calls: unknown[] = [];
  const client = {
    messages: {
      create: (params: unknown) => {
        calls.push(params);
        return Promise.resolve(message);
      },
    },
  } as unknown as Anthropic;
  return { client, calls };
}

const usage = {
  input_tokens: 10,
  output_tokens: 5,
  cache_read_input_tokens: 3,
  cache_creation_input_tokens: 2,
} as Anthropic.Usage;

describe('anthropic transport', () => {
  it('sends structured output, effort and a cached system prefix, with no tools or fallbacks', async () => {
    const { client, calls } = stubClient({
      content: [{ type: 'text', text: '{"ok":true}', citations: null }],
      stop_reason: 'end_turn',
      stop_details: null,
      usage,
    });
    const response = await createAnthropicTransport({ client }).send(request);
    expect(calls[0]).toEqual({
      model: 'claude-sonnet-5-5',
      max_tokens: 2_000,
      system: [{ type: 'text', text: 'SYSTEM', cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: 'USER' }],
      output_config: {
        effort: 'low',
        format: { type: 'json_schema', schema: request.outputJsonSchema },
      },
    });
    expect(response).toEqual({
      text: '{"ok":true}',
      stopReason: 'end_turn',
      refusalCategory: null,
      usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 3, cacheWriteTokens: 2 },
    });
  });

  it('maps a refusal and its category', async () => {
    const { client } = stubClient({
      content: [],
      stop_reason: 'refusal',
      stop_details: {
        type: 'refusal',
        category: 'cyber',
        explanation: null,
      },
      usage,
    });
    const response = await createAnthropicTransport({ client }).send(request);
    expect(response).toMatchObject({ stopReason: 'refusal', refusalCategory: 'cyber' });
  });

  it('treats an unknown failure as transient', async () => {
    const client = {
      messages: { create: () => Promise.reject(new Error('socket hang up')) },
    } as unknown as Anthropic;
    await expect(createAnthropicTransport({ client }).send(request)).rejects.toMatchObject({
      code: 'transient',
    });
  });

  it.each([
    [400, 'permanent'],
    [401, 'permanent'],
    [404, 'permanent'],
    [413, 'permanent'],
    [422, 'permanent'],
    [429, 'rate_limited'],
    [500, 'transient'],
    [503, 'overloaded'],
    [529, 'overloaded'],
  ])('classifies HTTP %i as %s and keeps Retry-After', async (status, code) => {
    const headers = new Headers({ 'retry-after': '7' });
    const sdkError = Anthropic.APIError.generate(status, { error: {} }, 'x', headers);
    const client = {
      messages: { create: () => Promise.reject(sdkError) },
    } as unknown as Anthropic;
    await expect(createAnthropicTransport({ client }).send(request)).rejects.toMatchObject({
      code,
      retryAfterMs: 7_000,
    });
  });

  it('classifies a connection failure as transient', async () => {
    const client = {
      messages: {
        create: () => Promise.reject(new Anthropic.APIConnectionError({ message: 'reset' })),
      },
    } as unknown as Anthropic;
    await expect(createAnthropicTransport({ client }).send(request)).rejects.toMatchObject({
      code: 'transient',
    });
  });
});
