import { useCallback, useEffect, useRef, useState } from 'react';
import {
  toHex,
  type Call,
  type FailureReason,
  type Outcome,
  type StepUpGrant,
} from '@autopilot/app-client';
import { observeCall } from './observed-call';
import { useData } from './provider';

export type WriteState =
  | { readonly status: 'idle' }
  | { readonly status: 'pending' }
  | { readonly status: 'done' }
  /** Offline: the write was not sent. The screen shows OFFLINE_WRITE. */
  | { readonly status: 'blocked' }
  | {
      readonly status: 'failed';
      readonly reason: FailureReason;
      readonly traceId: string;
      /** True after a failure with no response: the change may have gone through (UNKNOWN_OUTCOME). */
      readonly unknownOutcome: boolean;
    };

export interface WriteContext {
  /** Stays the same for a retry tap after a no-response failure; new after any answer. */
  readonly idempotencyKey: string;
  /** The same call carrying a step-up grant, for the resumed half of a step-up action (T-913). */
  readonly callWith: (grant: StepUpGrant) => Call;
}

export interface Write<A, R> {
  readonly state: WriteState;
  /** One call per tap. Ignored while a write is pending. Never repeated by the data layer. */
  readonly run: (args: A) => Promise<Outcome<R> | undefined>;
}

/**
 * A write (T-912 D7). It runs once per tap, is single-flight, never retries on its own and is never
 * aborted: if its screen goes away it runs to its end and the outcome is dropped, because an abort
 * would leave the server state unknown. While the app is offline it is not sent at all.
 */
export function useWrite<A, R>(
  send: (call: Call, args: A, context: WriteContext) => Promise<Outcome<R>>,
): Write<A, R> {
  const { client, transport } = useData();
  const [state, setState] = useState<WriteState>({ status: 'idle' });
  const pending = useRef(false);
  const mounted = useRef(true);
  const key = useRef<string | null>(null);
  const sendRef = useRef(send);
  sendRef.current = send;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const run = useCallback(
    async (args: A): Promise<Outcome<R> | undefined> => {
      if (pending.current) return undefined;
      if (client.isOffline()) {
        setState({ status: 'blocked' });
        return undefined;
      }
      pending.current = true;
      setState({ status: 'pending' });
      key.current ??= toHex(transport.randomBytes(16));
      const idempotencyKey = key.current;
      const observed = observeCall(transport);
      try {
        const outcome = await sendRef.current(observed.call, args, {
          idempotencyKey,
          callWith: observed.callWith,
        });
        const info = observed.info();
        if (outcome.ok || !info.noResponse) key.current = null;
        if (info.noResponse) client.markNoResponse();
        else if (info.responded) client.markResponded();
        if (mounted.current) {
          setState(
            outcome.ok
              ? { status: 'done' }
              : {
                  status: 'failed',
                  reason: outcome.reason,
                  traceId: info.traceId,
                  unknownOutcome: info.noResponse,
                },
          );
        }
        return outcome;
      } finally {
        pending.current = false;
      }
    },
    [client, transport],
  );

  return { state, run };
}
