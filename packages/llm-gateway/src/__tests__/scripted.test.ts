/**
 * Scripted mode (T-728 D12 amendment): what the gateway hands a scripted transport, and what a
 * scripted answer costs. The transport itself lives with the system-test fixtures
 * (fixtures/llm-script), so this suite uses a capturing stand-in with kind `scripted`.
 */
import { describe, expect, it as vitestIt } from 'vitest';
import { allowAllConsent } from '../testing.js';
import * as z from 'zod/v4';
import { createGateway } from '../gateway.js';
import { createMemoryLedger } from '../ledger.js';
import { resolveMode } from '../mode.js';
import { promptFromText } from '../prompts.js';
import { defineLlmRoute } from '../route.js';
import type { ModelTransport, TransportRequest } from '../transport.js';
import { reply, USAGE, USER_A, userRoute } from './support.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
function scripted(answer: unknown): ModelTransport & { requests: TransportRequest[] } {
  const requests: TransportRequest[] = [];
  return {
    kind: 'scripted',
    requests,
    send(req) {
      requests.push(req);
      // A responder that claims usage must still cost nothing.
      return Promise.resolve(reply(answer, { usage: USAGE }));
    },
  };
}

describe('scripted gateway mode', () => {
  it('resolves without the live opt-in, and in CI, because it never reaches a provider', () => {
    expect(resolveMode({ LLM_MODE: 'scripted' })).toBe('scripted');
    expect(resolveMode({ LLM_MODE: 'scripted', CI: 'true' })).toBe('scripted');
  });

  it('hands the transport exactly the validated, declared input the prompt was rendered from', async () => {
    const transport = scripted({ answer: 'yes' });
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport,
      ledger: createMemoryLedger(),
    });
    const input = { question: 'Why us?', facts: ['Built the payments API'] };
    await gateway.run(userRoute, { userId: USER_A }, input);
    expect(transport.requests[0]?.input).toEqual(input);
  });

  it('never lets an undeclared field reach the transport, so an S3 value cannot reach a responder', async () => {
    const transport = scripted({ answer: 'yes' });
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport,
      ledger: createMemoryLedger(),
    });
    const withS3 = { question: 'Why us?', facts: [], dateOfBirth: '1990-01-01' };
    const outcome = await gateway.run(userRoute, { userId: USER_A }, withS3).then(
      () => 'ran',
      (e: unknown) => (e as { code?: string }).code,
    );
    // Strict inputs refuse the call; either way nothing named dateOfBirth was sent.
    expect(outcome).toBe('input_invalid');
    expect(JSON.stringify(transport.requests)).not.toContain('1990-01-01');
  });

  it('refuses to define a route whose input reads an S3 column, so no responder input can hold one', () => {
    expect(() =>
      defineLlmRoute({
        name: 'answerFreeText',
        prompt: promptFromText('test-s3', 'x'),
        fields: { dob: { schema: z.string(), source: { column: 'answers.enc_value' } } },
        output: z.strictObject({ answer: z.string() }),
        cache: 'none',
        injectionSet: 'extract-requirements.json',
      }),
    ).toThrow(/S3|never/i);
  });

  it('records zero cost and transport=scripted on the ledger', async () => {
    const ledger = createMemoryLedger();
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: scripted({ answer: 'yes' }),
      ledger,
    });
    const result = await gateway.run(
      userRoute,
      { userId: USER_A },
      { question: 'Why us?', facts: [] },
    );
    expect(result.costUsdMicros).toBe(0);
    expect(ledger.rows).toEqual([
      expect.objectContaining({ outcome: 'ok', costUsdMicros: 0, transport: 'scripted' }),
    ]);
    expect(await ledger.userSpendSince(USER_A, new Date(0))).toBe(0);
  });
});
