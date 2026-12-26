/**
 * After a link-out the plan changes on the server, not here (T-933 section 3 point 6). When the app
 * comes back to the foreground within 30 minutes of the link-out it refetches the plan at 2, 4, 8,
 * 16 and 30 s, then every 30 s until 2 minutes have passed, and stops early once the plan changes.
 */
import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { RETURN_POLL_SECONDS, RETURN_WINDOW_MS } from '@autopilot/app-client/billing';

export interface ReturnPoll {
  /** Call right after the payment page opens. */
  readonly linkedOut: () => void;
}

export function useReturnPoll(plan: string | undefined, refresh: () => void): ReturnPoll {
  const linkedAt = useRef<number | null>(null);
  const planAtLinkOut = useRef<string | undefined>(undefined);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const planRef = useRef(plan);
  planRef.current = plan;
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  const stop = () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
  };

  // A changed plan ends the polling and the wait for a payment.
  useEffect(() => {
    if (linkedAt.current !== null && plan !== planAtLinkOut.current) {
      stop();
      linkedAt.current = null;
    }
  }, [plan]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      if (linkedAt.current === null || Date.now() - linkedAt.current > RETURN_WINDOW_MS) return;
      stop();
      timers.current = RETURN_POLL_SECONDS.map((s) =>
        setTimeout(() => {
          refreshRef.current();
        }, s * 1000),
      );
    });
    return () => {
      sub.remove();
      stop();
    };
  }, []);

  return {
    linkedOut: () => {
      linkedAt.current = Date.now();
      planAtLinkOut.current = planRef.current;
    },
  };
}
