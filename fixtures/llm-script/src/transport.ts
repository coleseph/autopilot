/**
 * Scripted transport (T-728 D12 amendment). The full-stack system test runs every process with
 * per-run ids, so recorded replay fixtures (keyed by a hash of the whole input) can never match.
 * Instead each route has a responder: deterministic code that maps the route's validated input to
 * its output JSON for the synthetic test persona.
 *
 * Only the system test builds this transport: the workers load this package through a computed,
 * dev-only dynamic import when LLM_MODE=scripted, which packages/config refuses outside dev and
 * test, in a deployed process, and without a literal loopback FIXTURE_NETWORK_ORIGIN. Everything after the transport still runs:
 * output schema, provenance, budgets and the ledger, so a responder that invents a claim fails the
 * same way a model would. Answers cost nothing (costOf) and ledger rows say `scripted`.
 */
import {
  LlmGatewayError,
  type ModelTransport,
  type TransportRequest,
  type TransportResponse,
} from '@autopilot/llm-gateway';

/**
 * A pure function of the route input: no I/O, no clock, no randomness. The input it receives is a
 * frozen deep copy, so it cannot change what the gateway goes on to validate.
 */
export type Responder = (input: Readonly<Record<string, unknown>>) => unknown;

export type Responders = Readonly<Record<string, Responder>>;

const ZERO_USAGE = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

function frozenCopy<T>(value: T): T {
  const copy = structuredClone(value);
  const freeze = (v: unknown): void => {
    if (v === null || typeof v !== 'object') return;
    Object.freeze(v);
    for (const child of Object.values(v)) freeze(child);
  };
  freeze(copy);
  return copy;
}

export function createScriptedTransport(responders: Responders): ModelTransport {
  const send = (request: TransportRequest): Promise<TransportResponse> => {
    const responder = Object.hasOwn(responders, request.route)
      ? responders[request.route]
      : undefined;
    if (responder === undefined) {
      return Promise.reject(
        new LlmGatewayError(
          'replay_miss',
          `no scripted responder for route ${request.route}`,
          request.route,
        ),
      );
    }
    if (request.input === undefined) {
      return Promise.reject(
        new LlmGatewayError('replay_miss', 'scripted call without its input', request.route),
      );
    }
    const output = responder(frozenCopy(request.input));
    return Promise.resolve({
      text: JSON.stringify(output),
      stopReason: 'end_turn',
      refusalCategory: null,
      usage: ZERO_USAGE,
    });
  };
  return { kind: 'scripted', send };
}
