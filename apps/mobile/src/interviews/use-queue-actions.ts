import { useState } from 'react';
import {
  INTERVIEW_ERROR,
  INTERVIEW_NOTICE,
  dismissInterview,
  linkInterview,
  setInterviewKind,
  scheduleInterview,
  thankYouSent,
} from '@autopilot/app-client/interviews';
import type { Outcome } from '@autopilot/app-client';
import type { InterviewKind } from '@autopilot/contracts';
import { useWrite, type Write } from '../data';

export type QueueAction =
  | { readonly kind: 'schedule'; readonly id: string; readonly at: string }
  | { readonly kind: 'link'; readonly id: string; readonly applicationId: string }
  | { readonly kind: 'interview_kind'; readonly id: string; readonly interviewKind: InterviewKind }
  | { readonly kind: 'thank_you'; readonly id: string }
  | { readonly kind: 'dismiss'; readonly id: string };

export interface QueueActions {
  readonly write: Write<QueueAction, string>;
  /** One line about the last action, in web's words, or null. */
  readonly message: { readonly ok: boolean; readonly text: string } | null;
  readonly run: (action: QueueAction) => void;
}

const failureText = (reason: string): string =>
  (Object.hasOwn(INTERVIEW_ERROR, reason)
    ? INTERVIEW_ERROR[reason]
    : INTERVIEW_ERROR.unavailable) ?? '';

/**
 * The three queue actions (schedule, thank-you, dismiss) on one write, so only one runs at a time and
 * a tap is never repeated. After any answer the queue is read again, so the screen shows what the
 * server holds.
 */
export function useQueueActions(reload: () => void): QueueActions {
  const [message, setMessage] = useState<QueueActions['message']>(null);
  const write = useWrite<QueueAction, string>((call, a): Promise<Outcome<string>> => {
    if (a.kind === 'schedule') return scheduleInterview(call, a.id, a.at);
    if (a.kind === 'interview_kind') return setInterviewKind(call, a.id, a.interviewKind);
    if (a.kind === 'link') return linkInterview(call, a.id, a.applicationId);
    if (a.kind === 'thank_you') return thankYouSent(call, a.id);
    return dismissInterview(call, a.id);
  });
  const run = (action: QueueAction) => {
    setMessage(null);
    void write.run(action).then((out) => {
      if (out === undefined) return;
      if (out.ok) {
        setMessage({
          ok: true,
          text:
            INTERVIEW_NOTICE[action.kind === 'interview_kind' ? 'kind' : action.kind] ?? 'Done.',
        });
        reload();
      } else {
        setMessage({ ok: false, text: failureText(out.reason) });
      }
    });
  };
  return { write, message, run };
}
