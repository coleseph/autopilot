import {
  newTraceparent,
  run,
  type Call,
  type StepUpGrant,
  type Transport,
} from '@autopilot/app-client';
import { markUpdateRequired } from './update-required';

/** What the data layer learns about one call besides its outcome. */
export interface CallInfo {
  /** The 32-hex trace id this call carried. The server logs it, so support can find the call. */
  readonly traceId: string;
  /** True when no response came back: the network failed or the call timed out. */
  readonly noResponse: boolean;
  /** True when some response came back, even an error status. */
  readonly responded: boolean;
  /** True when our own signal aborted it. An aborted call is dropped, never reported. */
  readonly aborted: boolean;
}

export interface ObservedCall {
  readonly call: Call;
  /** The same watched call carrying one step-up grant (T-913); used only to resume a parked action. */
  readonly callWith: (grant: StepUpGrant) => Call;
  readonly info: () => CallInfo;
}

export interface ObserveOptions {
  /** Reads pass a signal (cancel on leave, D6). Writes never do (section 5, point 1). */
  readonly signal?: AbortSignal;
  /** Reads pass a deadline. A deadline that passes counts as no response. */
  readonly timeoutMs?: number;
}

/**
 * One call through a transport, watched (T-912 D6, D9). The wrapper sets the trace id the call will
 * carry, passes the abort signal to `fetch`, and tells a network failure from an answer, because the
 * outcome alone cannot: its `unavailable` covers both a dropped connection and a 503.
 */
export function observeCall(transport: Transport, options: ObserveOptions = {}): ObservedCall {
  const traceId = newTraceparent((n) => transport.randomBytes(n)).split('-')[1] ?? '';
  let noResponse = false;
  let responded = false;
  const watched: Transport = {
    kind: transport.kind,
    preflight: (grant) => transport.preflight(grant),
    randomBytes: (n) => transport.randomBytes(n),
    traceId: () => traceId,
    // A call our own signal cancelled is dropped, never reported (T-936: only real failures).
    ...(transport.onCallFailed === undefined
      ? {}
      : {
          onCallFailed: (f) => {
            if (options.signal?.aborted !== true) transport.onCallFailed?.(f);
          },
        }),
    options: async (grant) => {
      const base = await transport.options(grant);
      const doFetch = base.fetch ?? fetch;
      return {
        ...base,
        fetch: async (input, init) => {
          const timer = new AbortController();
          const handle =
            options.timeoutMs === undefined
              ? undefined
              : setTimeout(() => {
                  timer.abort();
                }, options.timeoutMs);
          const signals = [
            options.signal,
            options.timeoutMs === undefined ? undefined : timer.signal,
          ];
          const signal = joinSignals(signals);
          try {
            const res = await doFetch(input, signal === undefined ? init : { ...init, signal });
            responded = true;
            // The server refused this build (T-914): the root shows the update page.
            if (res.status === 426) markUpdateRequired();
            return res;
          } catch (err) {
            // fetch threw before any response: the network failed or the deadline passed. A call
            // our own signal cancelled is not a failure, so it does not count.
            if (options.signal?.aborted !== true) noResponse = true;
            throw err;
          } finally {
            if (handle !== undefined) clearTimeout(handle);
          }
        },
      };
    },
  };
  return {
    call: (fn) => run(watched, fn),
    callWith: (grant) => (fn) => run(watched, fn, grant),
    info: () => ({ traceId, aborted: options.signal?.aborted === true, noResponse, responded }),
  };
}

function joinSignals(list: readonly (AbortSignal | undefined)[]): AbortSignal | undefined {
  const present = list.filter((s): s is AbortSignal => s !== undefined);
  if (present.length === 0) return undefined;
  if (present.length === 1) return present[0];
  const joined = new AbortController();
  for (const s of present) {
    if (s.aborted) joined.abort();
    else
      s.addEventListener(
        'abort',
        () => {
          joined.abort();
        },
        { once: true },
      );
  }
  return joined.signal;
}
