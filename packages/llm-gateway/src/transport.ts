/** The seam between the gateway and a model provider. Only anthropic-transport.ts talks to the SDK. */
import type { Effort, ModelId, TokenUsage } from './models.js';

export interface TransportRequest {
  readonly route: string;
  readonly model: ModelId;
  readonly effort: Effort;
  readonly maxTokens: number;
  readonly system: string;
  readonly user: string;
  readonly outputJsonSchema: Record<string, unknown>;
  /** Stable key of (route, prompt hash, model, effort, maxTokens, canonical input). */
  readonly fixtureKey: string;
  readonly promptVersion: string;
  /**
   * The route's validated input, exactly the declared fields that `user` was rendered from (S3 and
   * never-LLM sources are refused when the route is defined). Only the scripted transport reads it;
   * live and replay send or look up by `user` and `fixtureKey`.
   */
  readonly input?: Readonly<Record<string, unknown>>;
}

export type StopReason =
  | 'end_turn'
  | 'max_tokens'
  | 'refusal'
  | 'stop_sequence'
  | 'model_context_window_exceeded'
  | 'other';

export interface TransportResponse {
  readonly text: string;
  readonly stopReason: StopReason;
  readonly refusalCategory: string | null;
  readonly usage: TokenUsage;
}

/** One request in a batch. `key` is the provider's custom id: the gateway uses the item's fixture key. */
export interface BatchItem {
  readonly key: string;
  readonly request: TransportRequest;
}

export type BatchItemResult =
  | { readonly key: string; readonly kind: 'succeeded'; readonly response: TransportResponse }
  | { readonly key: string; readonly kind: 'errored' | 'expired' | 'canceled' };

/** `in_progress` until the provider reports the batch ended; then every item has a result. */
export type BatchStatus =
  | { readonly state: 'in_progress' }
  | { readonly state: 'ended'; readonly results: readonly BatchItemResult[] };

/**
 * The Message Batches API (T-713 part 3): half price, results within 24 h, not covered by zero data
 * retention (so the gateway only sends all-S0 routes here). Optional on a transport.
 */
export interface BatchTransport {
  create(items: readonly BatchItem[]): Promise<string>;
  poll(batchId: string): Promise<BatchStatus>;
  cancel(batchId: string): Promise<void>;
}

export type TransportKind = 'live' | 'replay' | 'record' | 'scripted';

export interface ModelTransport {
  readonly kind: TransportKind;
  send(request: TransportRequest): Promise<TransportResponse>;
  readonly batch?: BatchTransport;
}
