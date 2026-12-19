/**
 * Live transport over the Anthropic SDK. This file is the only importer of the SDK in the
 * repository (ESLint no-restricted-imports and Semgrep enforce it outside this package).
 *
 * - Structured outputs: `output_config.format` carries the route's JSON schema; the gateway
 *   still validates the reply with the route's Zod schema.
 * - Effort comes from the routing table; thinking is left at the model default (adaptive),
 *   which is the only mode Sonnet 5.5 and Opus 5.5 accept with effort.
 * - Prompt caching: the system prompt is a stable prefix marked `cache_control: ephemeral`.
 * - Refusals: no server-side `fallbacks`. Every fallback target the API offers for these
 *   models is outside ADR-0008's allowlist, so a refusal ends the call with a typed error and
 *   the caller routes the work to needs_you.
 */
import Anthropic from '@anthropic-ai/sdk';
import { LlmGatewayError } from './errors.js';
import type {
  ModelTransport,
  StopReason,
  TransportRequest,
  TransportResponse,
} from './transport.js';

export interface AnthropicTransportOptions {
  /** Injected for tests; production builds it from the secret manager (never from code). */
  readonly client?: Anthropic;
  /** From the process's validated boot config; without it the SDK reads ANTHROPIC_API_KEY. */
  readonly apiKey?: string;
  readonly timeoutMs?: number;
}

const KNOWN_STOPS = new Set<string>([
  'end_turn',
  'max_tokens',
  'refusal',
  'stop_sequence',
  'model_context_window_exceeded',
]);

function toResponse(message: Anthropic.Message): TransportResponse {
  const text = message.content
    .filter((b): b is Anthropic.TextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('');
  const stop = message.stop_reason ?? 'other';
  const usage = message.usage;
  return {
    text,
    stopReason: (KNOWN_STOPS.has(stop) ? stop : 'other') as StopReason,
    refusalCategory:
      message.stop_reason === 'refusal' ? (message.stop_details?.category ?? null) : null,
    usage: {
      inputTokens: usage.input_tokens,
      outputTokens: usage.output_tokens,
      cacheReadTokens: usage.cache_read_input_tokens ?? 0,
      cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
    },
  };
}

export function createAnthropicTransport(options: AnthropicTransportOptions = {}): ModelTransport {
  const client =
    options.client ??
    new Anthropic({
      timeout: options.timeoutMs ?? 120_000,
      ...(options.apiKey === undefined ? {} : { apiKey: options.apiKey }),
    });
  return {
    kind: 'live',
    async send(request: TransportRequest): Promise<TransportResponse> {
      try {
        const message = await client.messages.create({
          model: request.model,
          max_tokens: request.maxTokens,
          system: [{ type: 'text', text: request.system, cache_control: { type: 'ephemeral' } }],
          messages: [{ role: 'user', content: request.user }],
          output_config: {
            effort: request.effort,
            format: { type: 'json_schema', schema: request.outputJsonSchema },
          },
        });
        return toResponse(message);
      } catch (err) {
        throw new LlmGatewayError('transport_failed', 'model call failed', request.route, {
          cause: err,
        });
      }
    },
  };
}
