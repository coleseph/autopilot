import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Call, FailureReason, Outcome } from '@autopilot/app-client';
import { observeCall } from './observed-call';
import { useData } from './provider';

/** A read that gets no answer in this long counts as no response (design section 5, point 2). */
export const READ_TIMEOUT_MS = 20_000;

export type QueryState<T> =
  | { readonly status: 'loading' }
  | {
      readonly status: 'ready';
      readonly data: T;
      /** When the data was fetched. With `old` set the screen says how long ago. */
      readonly fetchedAt: number;
      /** True while the app is offline: the data is shown, marked as old. */
      readonly old: boolean;
    }
  | {
      readonly status: 'error';
      readonly reason: FailureReason;
      readonly traceId: string;
      readonly offline: boolean;
    };

export interface Query<T> {
  readonly state: QueryState<T>;
  /** True while a fetch is running, whether or not data is already on screen. */
  readonly refreshing: boolean;
  /** Pull to refresh and the retry button. Reads never retry on their own. */
  readonly refresh: () => void;
}

/**
 * Loads one read through the cache (T-912 D4 to D6). Cached data shows at once and refetches in the
 * background when older than the staleness window. The fetch is cancelled when the screen leaves or
 * the key changes, and a cancelled result never reaches the cache or the screen.
 */
export function useQuery<T>(key: string, load: (call: Call) => Promise<Outcome<T>>): Query<T> {
  const { client, transport } = useData();
  useSyncExternalStore(client.subscribe, client.snapshot, client.snapshot);
  const [failure, setFailure] = useState<{
    key: string;
    reason: FailureReason;
    traceId: string;
  } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const loadRef = useRef(load);
  loadRef.current = load;
  const running = useRef<AbortController | null>(null);

  const fetchNow = useCallback(() => {
    running.current?.abort();
    const controller = new AbortController();
    running.current = controller;
    const observed = observeCall(transport, {
      signal: controller.signal,
      timeoutMs: READ_TIMEOUT_MS,
    });
    setRefreshing(true);
    void loadRef.current(observed.call).then((outcome) => {
      if (controller.signal.aborted) return;
      const info = observed.info();
      setRefreshing(false);
      if (info.responded) client.markResponded();
      if (outcome.ok) {
        client.set(key, outcome.value);
        setFailure(null);
        return;
      }
      if (info.noResponse) client.markNoResponse();
      setFailure({ key, reason: outcome.reason, traceId: info.traceId });
    });
  }, [client, transport, key]);

  useEffect(() => {
    const entry = client.get(key);
    if (entry === undefined || client.isStale(entry)) fetchNow();
    return () => {
      running.current?.abort();
      running.current = null;
    };
  }, [client, key, fetchNow]);

  const entry = client.get(key);
  const offline = client.isOffline();
  let state: QueryState<T>;
  if (entry !== undefined) {
    state = {
      status: 'ready',
      data: entry.value as T,
      fetchedAt: entry.fetchedAt,
      old: offline,
    };
  } else if (failure !== null && failure.key === key) {
    state = { status: 'error', reason: failure.reason, traceId: failure.traceId, offline };
  } else {
    state = { status: 'loading' };
  }
  return { state, refreshing, refresh: fetchNow };
}
