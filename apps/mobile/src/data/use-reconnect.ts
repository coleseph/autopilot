import { useCallback, useRef, useState } from 'react';
import type { Call, Outcome } from '@autopilot/app-client';
import { observeCall, type CallInfo } from './observed-call';
import { useData } from './provider';

export interface Reconnect {
  /** True while the probe is in flight. */
  readonly checking: boolean;
  /** Sends one cheap read. Any answer, even an error status, ends the offline state. */
  readonly retry: () => Promise<CallInfo>;
}

/**
 * The way out of the offline state (T-912 section 5, point 2, and the part 2 review). Only an answer
 * from the server clears it, so while offline a write is blocked until something has been heard back.
 * The offline banner's Try again calls `retry` with a cheap read, such as the current user. One probe
 * runs at a time, and a probe is a read: it has a deadline and is never a write.
 */
export function useReconnect(probe: (call: Call) => Promise<Outcome<unknown>>): Reconnect {
  const { client, transport } = useData();
  const [checking, setChecking] = useState(false);
  const running = useRef<Promise<CallInfo> | null>(null);
  const probeRef = useRef(probe);
  probeRef.current = probe;

  const retry = useCallback((): Promise<CallInfo> => {
    if (running.current !== null) return running.current;
    const observed = observeCall(transport, { timeoutMs: 10_000 });
    setChecking(true);
    const run = probeRef
      .current(observed.call)
      .catch(() => undefined)
      .then(() => {
        const info = observed.info();
        if (info.responded) client.markResponded();
        else if (info.noResponse) client.markNoResponse();
        return info;
      })
      .finally(() => {
        running.current = null;
        setChecking(false);
      });
    running.current = run;
    return run;
  }, [client, transport]);

  return { checking, retry };
}
