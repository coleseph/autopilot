import { allowAllConsent } from '@autopilot/llm-gateway/testing';
import {
  createGateway,
  createMemoryLedger,
  extractRequirements,
  type LlmRoute,
  type ModelTransport,
  type TransportRequest,
} from '@autopilot/llm-gateway';
import type { EvalCase } from './types.js';

export const route = extractRequirements as LlmRoute<unknown>;

export const GOOD = {
  requirements: [
    { text: '3+ years of Go', kind: 'experience', required: true, years: 3 },
    { text: 'PostgreSQL', kind: 'skill', required: true, years: null },
  ],
  seniority: 'senior',
};

export const DEGRADED = {
  requirements: [{ text: 'Go', kind: 'skill', required: false, years: null }],
  seniority: null,
};

/** A transport that answers every request with `reply(request)`; usage is fixed so cost is predictable. */
export function scripted(reply: (req: TransportRequest) => unknown): ModelTransport {
  return {
    kind: 'replay',
    send: (req) =>
      Promise.resolve({
        text: JSON.stringify(reply(req)),
        stopReason: 'end_turn' as const,
        refusalCategory: null,
        usage: { inputTokens: 500, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 },
      }),
  };
}

export const gatewayFor = (transport: ModelTransport) =>
  createGateway({ consent: allowAllConsent(), transport, ledger: createMemoryLedger() });

export const goldenCases = (n: number): EvalCase[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `case-${String(i)}`,
    input: {
      title: `Backend Engineer ${String(i)}`,
      description: 'We need 3+ years of Go and PostgreSQL.',
    },
    expected: GOOD,
  }));
