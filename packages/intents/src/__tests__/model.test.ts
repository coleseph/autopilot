/** The model stage through the real gateway (replay-style fake transport, no network). */
import { allowAllConsent } from '@autopilot/llm-gateway/testing';
import {
  createGateway,
  createMemoryLedger,
  type ModelTransport,
  type TransportRequest,
} from '@autopilot/llm-gateway';
import { describe, expect, it as vitestIt } from 'vitest';
import { createGatewayClassifier } from '../model.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
describe('createGatewayClassifier', () => {
  it('sends the question delimited as untrusted and the candidates as key: label lines', async () => {
    const seen: TransportRequest[] = [];
    const transport: ModelTransport = {
      kind: 'replay',
      send(req) {
        seen.push(req);
        return Promise.resolve({
          text: JSON.stringify({ intent: 'why_this_role', confidence: 0.92 }),
          stopReason: 'end_turn',
          refusalCategory: null,
          usage: { inputTokens: 300, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 },
        });
      },
    };
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport,
      ledger: createMemoryLedger(),
    });
    const classifier = createGatewayClassifier(gateway, { userId: null });
    const out = await classifier.classify('What made you apply?', [
      { key: 'why_this_role', label: 'Why this company or role' },
      { key: 'email', label: 'Email address' },
    ]);
    expect(out).toEqual({ intent: 'why_this_role', confidence: 0.92 });
    expect(seen[0]?.route).toBe('classifyIntent');
    expect(seen[0]?.model).toBe('claude-sonnet-5-5');
    expect(seen[0]?.user).toMatch(/<untrusted id="[a-f0-9]{16}" field="question">/);
    expect(seen[0]?.user).toContain(
      'why_this_role: Why this company or role\nemail: Email address',
    );
  });
});
