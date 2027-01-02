'use client';

import { INTRO_TARGET_SECONDS, timerVerdict } from '@autopilot/app-client/introduce';
import type { IntroAnswerKind } from '@autopilot/contracts';
import { Button } from '@autopilot/ui';
import { useEffect, useRef, useState } from 'react';

const SAY = {
  on_time: 'On time. That is the length to aim for.',
  too_short: 'A little short. You have room to add one more thing.',
  too_long: 'A little long. Cut the part that matters least.',
} as const;

/**
 * Practise saying an answer out loud against the clock (T-846). The timer measures the person's own
 * reading time in the browser and compares it with the target for the kind. Nothing is recorded or sent.
 */
export function IntroTimer({ kind }: { readonly kind: IntroAnswerKind }) {
  const target = INTRO_TARGET_SECONDS[kind];
  const [running, setRunning] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [done, setDone] = useState(false);
  const startedAt = useRef(0);

  useEffect(() => {
    if (!running) return undefined;
    const t = setInterval(() => {
      setSeconds(Math.round((Date.now() - startedAt.current) / 1000));
    }, 250);
    return () => {
      clearInterval(t);
    };
  }, [running]);

  const toggle = () => {
    if (running) {
      setRunning(false);
      setDone(true);
      return;
    }
    startedAt.current = Date.now();
    setSeconds(0);
    setDone(false);
    setRunning(true);
  };

  return (
    <div>
      <p aria-live="off">
        {String(seconds)} s of {String(target)} s
      </p>
      <Button type="button" variant="secondary" onClick={toggle}>
        {running ? 'Stop' : 'Practise out loud'}
      </Button>
      {done ? <p role="status">{SAY[timerVerdict(seconds, target)]}</p> : null}
    </div>
  );
}
