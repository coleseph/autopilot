/**
 * never_llm guard (AC 4, T-005 S1 / TM-LLM-02). Generated from the register: every column
 * classed S3 or flagged N is tried as an input field of every route in the routing table, and
 * as an undeclared key at call time.
 */
import { allowAllConsent } from '../testing.js';
import { describe, expect, it } from 'vitest';
import * as z from 'zod/v4';
import { isLlmError } from '../errors.js';
import { neverLlmColumns } from '../fields.js';
import { createGateway } from '../gateway.js';
import { createMemoryLedger } from '../ledger.js';
import { promptFromText } from '../prompts.js';
import { defineLlmRoute, type LlmRoute } from '../route.js';
import { ROUTING_TABLE, type RouteName } from '../routing.js';
import { classifyIntent } from '../routes/classify-intent.js';
import { extractRequirements } from '../routes/extract-requirements.js';
import { fakeTransport, reply, userRoute, USER_A } from './support.js';

const forbidden = neverLlmColumns();
const routes = Object.keys(ROUTING_TABLE) as RouteName[];

describe('never_llm guard', () => {
  it('the register has S3 and N columns to test (sanity)', () => {
    expect(forbidden).toContain('answers.enc_value');
    expect(forbidden).toContain('users.legal_name');
    expect(forbidden.length).toBeGreaterThanOrEqual(15);
  });

  it.each(routes)('route %s refuses every S3 / never_llm column at registration', (name) => {
    for (const column of forbidden) {
      let caught: unknown;
      try {
        defineLlmRoute({
          name,
          prompt: promptFromText('guard-test', 'x'),
          fields: { value: { schema: z.string(), source: { column } } },
          output: z.strictObject({ ok: z.boolean() }),
          cache: 'none',
          injectionSet: 'extract-requirements.json',
        });
      } catch (err) {
        caught = err;
      }
      expect(isLlmError(caught, 'never_llm_field'), `${name} accepted ${column}`).toBe(true);
    }
  });

  const callable: [string, LlmRoute<unknown>][] = [
    ['extractRequirements', extractRequirements],
    ['classifyIntent', classifyIntent],
    ['answerFreeText', userRoute],
  ];
  it.each(callable)(
    'route %s rejects an S3 / N column passed as an undeclared key',
    async (_, route) => {
      const transport = fakeTransport(() => reply({}));
      const gateway = createGateway({
        consent: allowAllConsent(),
        transport,
        ledger: createMemoryLedger(),
      });
      const bases = new Map<LlmRoute<unknown>, Record<string, unknown>>([
        [extractRequirements, { title: 't', description: 'd' }],
        [classifyIntent, { question: 'q', candidates: 'email: Email' }],
      ]);
      const base = bases.get(route) ?? { question: 'q', facts: ['f'] };
      for (const column of forbidden) {
        const key = column.split('.')[1] as string;
        const input = { ...base, [key]: 'secret value' };
        await expect(gateway.run(route, { userId: USER_A }, input)).rejects.toMatchObject({
          code: 'input_invalid',
        });
      }
      expect(transport.requests).toHaveLength(0);
    },
  );
});
