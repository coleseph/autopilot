/**
 * T-805 (docs/design/T-805.md section 6): type-level tests, checked by `tsc` (pnpm typecheck). Each
 * `@ts-expect-error` fails the build when the line stops being an error, so a trace id can never
 * again be a loose string, a null or left out on the writes that carry one.
 */
import type { TraceOrigin } from '@autopilot/contracts';
import type { OpsTxRequest, SystemTxRequest } from './tx.js';
import type { ApplyTransitionInput } from './applications.js';

declare const origin: TraceOrigin;

export const okSystem: SystemTxRequest = { scope: 'discovery', reason: 'r', trace: origin };
export const okOps: OpsTxRequest = { reason: 'r', trace: origin };

// @ts-expect-error a system transaction takes an origin, not a string trace id
export const stringId: SystemTxRequest = { scope: 'discovery', reason: 'r', traceId: 'x' };
// @ts-expect-error the origin is required
export const noOrigin: SystemTxRequest = { scope: 'discovery', reason: 'r' };
// @ts-expect-error null is not an origin
export const nullOrigin: SystemTxRequest = { scope: 'discovery', reason: 'r', trace: null };
// @ts-expect-error a bare string is not an origin
export const stringOrigin: SystemTxRequest = { scope: 'discovery', reason: 'r', trace: 'x' };
// @ts-expect-error an ops transaction takes an origin too
export const opsString: OpsTxRequest = { reason: 'r', traceId: 'x' };

// A transition carries its origin; it cannot be left out or null.
export type TransitionTrace = ApplyTransitionInput['trace'];
export const transitionTrace: TransitionTrace = origin;
// @ts-expect-error null is not a transition trace
export const nullTransitionTrace: TransitionTrace = null;
