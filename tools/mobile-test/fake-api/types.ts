/**
 * Fixture types (T-908 section 2). A handler is typed from its contract: `z.output` of the request
 * parts it receives and `z.input` of the response it returns, so most fixture mistakes are compile
 * errors before the server's runtime check sees them.
 */
import type { z } from 'zod';
import type { ErrorCode, routes } from '@autopilot/contracts';

type Routes = typeof routes;
export type ContractId = keyof Routes;

type Out<S> = S extends z.ZodType ? z.output<S> : undefined;
type In<S> = S extends z.ZodType ? z.input<S> : never;

export interface FakeRequest<I extends ContractId> {
  readonly params: Out<Routes[I] extends { params: infer P } ? P : undefined>;
  readonly query: Out<Routes[I] extends { query: infer Q } ? Q : undefined>;
  readonly body: Out<Routes[I] extends { body: infer B } ? B : undefined>;
  readonly userId: string;
}

/** What a handler returns instead of a value to answer with the API's error envelope. */
export interface Failure {
  readonly failure: true;
  readonly code: ErrorCode;
  readonly message: string;
}

export function fail(code: ErrorCode, message = 'fixture failure'): Failure {
  return { failure: true, code, message };
}

export function isFailure(value: unknown): value is Failure {
  return (
    typeof value === 'object' && value !== null && (value as { failure?: unknown }).failure === true
  );
}

export type Handler<I extends ContractId, S> =
  | In<Routes[I]['response']>
  | Failure
  | ((req: FakeRequest<I>, state: S) => In<Routes[I]['response']> | Failure);

export type Handlers<S> = { [I in ContractId]?: Handler<I, S> };

/** A bound scenario: a fresh state and one untyped function per contract id it answers. */
export interface Scenario {
  readonly name: string;
  start(): Map<string, (req: unknown) => unknown>;
}

/** Declares a scenario. `state` runs on every start and reset, so a flow always begins clean. */
export function defineScenario<S>(def: {
  readonly name: string;
  readonly state: () => S;
  readonly handlers: Handlers<S>;
}): Scenario {
  return {
    name: def.name,
    start() {
      const state = def.state();
      const bound = new Map<string, (req: unknown) => unknown>();
      for (const [id, handler] of Object.entries(def.handlers)) {
        bound.set(id, (req) =>
          typeof handler === 'function'
            ? (handler as (r: unknown, s: S) => unknown)(req, state)
            : handler,
        );
      }
      return bound;
    },
  };
}

export type ViolationKind =
  | 'unknown_route'
  | 'audience'
  | 'bad_token'
  | 'bad_request'
  | 'unexpected_body'
  | 'no_fixture'
  | 'bad_response'
  | 'bad_error_code'
  | 'egress';

export interface Violation {
  readonly kind: ViolationKind;
  readonly contract: string | null;
  readonly method: string;
  readonly path: string;
  /** Zod issue paths and codes only, never values (the same rule as the API's own errors). */
  readonly issues: readonly { readonly path: string; readonly code: string }[];
}

export interface CallRecord {
  readonly contract: string | null;
  readonly method: string;
  readonly path: string;
  readonly status: number;
  readonly userId: string | null;
}
