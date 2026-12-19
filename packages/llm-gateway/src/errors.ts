/** Typed gateway errors. Callers branch on `code`, never on messages. */
export type LlmErrorCode =
  | 'route_invalid'
  | 'input_invalid'
  | 'never_llm_field'
  | 'over_budget'
  | 'budget_unavailable'
  | 'refused'
  | 'truncated'
  | 'schema_invalid'
  | 'replay_miss'
  | 'live_not_allowed'
  | 'transport_failed';

export class LlmGatewayError extends Error {
  readonly code: LlmErrorCode;
  readonly route: string | undefined;

  constructor(code: LlmErrorCode, message: string, route?: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'LlmGatewayError';
    this.code = code;
    this.route = route;
  }
}

export function isLlmError(err: unknown, code?: LlmErrorCode): err is LlmGatewayError {
  return err instanceof LlmGatewayError && (code === undefined || err.code === code);
}
