import { useState } from 'react';
import type { Call, Outcome } from '@autopilot/app-client';
import { refusalText, REVIEW_OUTCOME_TEXT, type ReviewOutcome } from '@autopilot/app-client/review';
import { useWrite, type WriteState } from '../data';
import { clientKeyOf, DRAFT_CHANGED_PHONE } from './copy';

export interface DecisionNote {
  readonly tone: 'success' | 'danger';
  readonly text: string;
}

export interface Decision<A> {
  readonly state: WriteState;
  readonly note: DecisionNote | null;
  readonly run: (args: A) => Promise<void>;
}

/**
 * One review decision (T-919) over the data layer's write (T-912 D7): one call per tap, never
 * retried, single-flight. What the screen says after it:
 * - it went through: the decision's own words, and the review reloads;
 * - the draft changed: the review reloads and the phone asks again (AC 1);
 * - another refusal: web's words for it (AC 2);
 * - an answered failure: "nothing was changed". A write with no response gets no note here, because
 *   `WriteNote` says the change may have gone through.
 */
export function useDecision<A>(
  send: (call: Call, args: A, clientKey: string) => Promise<Outcome<ReviewOutcome>>,
  done: string,
  reload: () => void,
): Decision<A> {
  const write = useWrite<A, ReviewOutcome>((call, args, ctx) =>
    send(call, args, clientKeyOf(ctx.idempotencyKey)),
  );
  const [note, setNote] = useState<DecisionNote | null>(null);
  const run = async (args: A) => {
    setNote(null);
    const res = await write.run(args);
    if (res === undefined) return;
    if (!res.ok) {
      if (res.reason !== 'signed_out')
        setNote({ tone: 'danger', text: REVIEW_OUTCOME_TEXT.unavailable });
      return;
    }
    const out = res.value;
    if (out.ok || out.kind === 'draft_changed') reload();
    if (out.ok) setNote({ tone: 'success', text: done });
    else if (out.kind === 'draft_changed') setNote({ tone: 'danger', text: DRAFT_CHANGED_PHONE });
    else setNote({ tone: 'danger', text: refusalText(out) ?? REVIEW_OUTCOME_TEXT.unavailable });
  };
  // A write with no response must not say "nothing was changed".
  const shown = write.state.status === 'failed' && write.state.unknownOutcome ? null : note;
  return { state: write.state, note: shown, run };
}
