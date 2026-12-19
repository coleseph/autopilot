/**
 * The model stage through the LLM gateway (classifyIntent route, Sonnet 5.5 low effort). The
 * raw question label is sent, not the normalized form, because the model reads phrasing better;
 * it is public form text and is delimited as untrusted by the gateway.
 */
import { classifyIntent, type CallContext, type Gateway } from '@autopilot/llm-gateway';
import type { ModelClassifier } from './matcher.js';

export function createGatewayClassifier(gateway: Gateway, ctx: CallContext): ModelClassifier {
  return {
    async classify(question, candidates) {
      const lines = candidates.map((c) => `${c.key}: ${c.label}`).join('\n');
      const result = await gateway.run(classifyIntent, ctx, { question, candidates: lines });
      return result.output;
    },
  };
}
