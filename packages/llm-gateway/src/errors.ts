/** Typed gateway errors. Callers branch on `code`, never on messages. */
export type LlmErrorCode =
  | 'route_invalid'
  | 'input_invalid'
  | 'never_llm_field'
  | 'over_budget'
  | 'budget_unavailable'
  /** T-924: the user has not allowed AI use at the current disclosure version. Never retried. */
  | 'consent_required'
  /** T-924: the consent answer could not be read, so the call is refused (fail closed). Retryable. */
  | 'consent_unavailable'
  | 'refused'
  | 'truncated'
  | 'schema_invalid'
  | 'replay_miss'
  | 'live_not_allowed'
  | 'transport_failed'
  /** Provider said slow down (429). Retryable, after Retry-After when given. */
  | 'rate_limited'
  /** Provider overloaded (529, 503). Retryable; sustained overload opens the breaker. */
  | 'overloaded'
  /** Network failure, timeout or a 5xx that may pass. Retryable. */
  | 'transient'
  /** The request itself was wrong (400, 401, 403, 404, 413, 422). Never retried. */
  | 'permanent';

export class LlmGatewayError extends Error {
  readonly code: LlmErrorCode;
  readonly route: string | undefined;

  /** From the provider's Retry-After, when it sent one. */
  readonly retryAfterMs: number | undefined;

  /**
   * Set when a batch create failed in a way that may have come after the provider accepted it: the
   * budget hold is left open (it expires on its own, at most 26 h), and this is its id.
   */
  readonly ambiguousHoldId: string | undefined;

  /**
   * Whose limit a refusal for budget was (T-980 D8): the person's own daily share, or one of the
   * product's (a route, a pot or the open batches). A caller must not tell a person that they used
   * up their allowance when the limit was ours.
   */
  readonly limit: 'user' | 'product' | undefined;

  constructor(
    code: LlmErrorCode,
    message: string,
    route?: string,
    options?: {
      cause?: unknown;
      retryAfterMs?: number | undefined;
      ambiguousHoldId?: string | undefined;
      limit?: 'user' | 'product' | undefined;
    },
  ) {
    super(message, options);
    this.name = 'LlmGatewayError';
    this.code = code;
    this.route = route;
    this.retryAfterMs = options?.retryAfterMs;
    this.ambiguousHoldId = options?.ambiguousHoldId;
    this.limit = options?.limit;
  }

  /** True when the same call may succeed later: a workflow step should retry, not give up. */
  get retryable(): boolean {
    return (
      this.code === 'rate_limited' ||
      this.code === 'overloaded' ||
      this.code === 'transient' ||
      this.code === 'budget_unavailable' ||
      this.code === 'consent_unavailable'
    );
  }
}

export function isLlmError(err: unknown, code?: LlmErrorCode): err is LlmGatewayError {
  return err instanceof LlmGatewayError && (code === undefined || err.code === code);
}
