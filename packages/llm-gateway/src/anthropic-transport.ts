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
import { classifyHttpStatus, retryAfterMs } from './resilience.js';
import type {
  BatchItemResult,
  BatchStatus,
  BatchTransport,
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

/**
 * Turns an SDK failure into a typed gateway error. The SDK's own retries are off (`maxRetries: 0`)
 * so the gateway sees every attempt: it owns retries, backoff and the overload breaker.
 */
export function toGatewayError(err: unknown, route: string): LlmGatewayError {
  if (err instanceof LlmGatewayError) return err;
  if (err instanceof Anthropic.APIError) {
    const headers = err.headers as Headers | undefined;
    const httpStatus = err.status as number | undefined;
    const code = classifyHttpStatus(httpStatus);
    const status = httpStatus === undefined ? 'no response' : `HTTP ${String(httpStatus)}`;
    return new LlmGatewayError(code, `model call failed (${status})`, route, {
      cause: err,
      retryAfterMs: headers === undefined ? undefined : retryAfterMs((n) => headers.get(n)),
    });
  }
  return new LlmGatewayError('transient', 'model call failed', route, { cause: err });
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

/** The message parameters for one request; the same for a single call and for a batch item. */
function messageParams(request: TransportRequest): Anthropic.MessageCreateParamsNonStreaming {
  return {
    model: request.model,
    max_tokens: request.maxTokens,
    system: [{ type: 'text', text: request.system, cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: request.user }],
    output_config: {
      effort: request.effort,
      format: { type: 'json_schema', schema: request.outputJsonSchema },
    },
  };
}

function batchTransport(client: Anthropic): BatchTransport {
  const route = 'batch';
  return {
    async create(items) {
      try {
        const batch = await client.messages.batches.create({
          requests: items.map((i) => ({ custom_id: i.key, params: messageParams(i.request) })),
        });
        return batch.id;
      } catch (err) {
        throw toGatewayError(err, route);
      }
    },
    async poll(batchId): Promise<BatchStatus> {
      try {
        const batch = await client.messages.batches.retrieve(batchId);
        if (batch.processing_status !== 'ended') return { state: 'in_progress' };
        const results: BatchItemResult[] = [];
        for await (const entry of await client.messages.batches.results(batchId)) {
          const key = entry.custom_id;
          const r = entry.result;
          if (r.type === 'succeeded') {
            results.push({ key, kind: 'succeeded', response: toResponse(r.message) });
          } else {
            results.push({ key, kind: r.type });
          }
        }
        return { state: 'ended', results };
      } catch (err) {
        throw toGatewayError(err, route);
      }
    },
    async cancel(batchId) {
      try {
        await client.messages.batches.cancel(batchId);
      } catch (err) {
        throw toGatewayError(err, route);
      }
    },
  };
}

export function createAnthropicTransport(options: AnthropicTransportOptions = {}): ModelTransport {
  const client =
    options.client ??
    new Anthropic({
      timeout: options.timeoutMs ?? 120_000,
      maxRetries: 0,
      ...(options.apiKey === undefined ? {} : { apiKey: options.apiKey }),
    });
  return {
    kind: 'live',
    batch: batchTransport(client),
    async send(request: TransportRequest): Promise<TransportResponse> {
      try {
        return toResponse(await client.messages.create(messageParams(request)));
      } catch (err) {
        throw toGatewayError(err, request.route);
      }
    },
  };
}
