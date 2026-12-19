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

export interface ModelTransport {
  readonly kind: 'live' | 'replay' | 'record';
  send(request: TransportRequest): Promise<TransportResponse>;
}
