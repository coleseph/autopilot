/**
 * "I sent it myself" (T-1021): the person tells us they sent an application on the employer's own
 * site, and can take that back. One rule for the web page and the phone screen. A refusal the
 * person can act on comes back as a value; any other failure stays the call's own failure.
 */
import {
  ApiError,
  applicationsMarkSent,
  applicationsUndoSubmit,
  callRoute,
  type ApplicationState,
} from '@autopilot/contracts';
import type { Call } from '../call.js';
import type { Outcome } from '../outcome.js';
import type { PipelineApplication } from './view.js';

/** The states the person can mark from. Never `submitting`: a send is under way. */
const MARKABLE: ReadonlySet<ApplicationState> = new Set([
  'awaiting_review',
  'approved',
  'manual_prep',
  'auto_ready',
  'needs_you',
]);

export const SELF_SENT_TEXT = {
  mark: 'I sent it myself',
  marking: 'Saving…',
  undo: 'Undo: I did not send it',
  undoing: 'Undoing…',
  marked: 'Marked as sent by you. Nothing was sent by Autopilot.',
  undone: 'Taken back. It is where it was before you marked it.',
  hint: 'Use this only if you already sent this application on the employer’s site.',
  waiting:
    'Autopilot is still waiting on a question for this application. Answer it on Today first.',
  noDraft: 'There is no draft to keep for this application, so it cannot be marked as sent.',
  state: 'This application cannot be marked as sent right now. Refresh the page and check it.',
  undoState: 'It can only be taken back right after you marked it.',
  failed: 'Could not save that. Nothing was changed. Try again.',
} as const;

export type SelfSentOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly kind: 'workflow_waiting' | 'no_draft' | 'state' };

/** Whether the page offers "I sent it myself": a markable state. */
export function canMarkSent(a: Pick<PipelineApplication, 'state'>): boolean {
  return MARKABLE.has(a.state);
}

/**
 * Whether the page offers the Undo: submitted, and the latest thing on the timeline was you. The
 * server decides for real and refuses any other case.
 */
export function canUndoMarkSent(a: Pick<PipelineApplication, 'state' | 'timeline'>): boolean {
  return a.state === 'submitted' && a.timeline.at(-1)?.actor === 'you';
}

/** The words for a refusal; `null` for a success. */
export function selfSentRefusalText(out: SelfSentOutcome): string | null {
  if (out.ok) return null;
  if (out.kind === 'workflow_waiting') return SELF_SENT_TEXT.waiting;
  if (out.kind === 'no_draft') return SELF_SENT_TEXT.noDraft;
  return SELF_SENT_TEXT.state;
}

function refusalOf(err: unknown): SelfSentOutcome | null {
  if (!(err instanceof ApiError) || err.body.error.code !== 'conflict') return null;
  const first = err.body.error.details?.[0]?.code;
  if (first === 'workflow_waiting' || first === 'no_draft') return { ok: false, kind: first };
  return { ok: false, kind: 'state' };
}

async function send(call: Call, run: Parameters<Call>[0]): Promise<Outcome<SelfSentOutcome>> {
  return call(async (opts): Promise<SelfSentOutcome> => {
    try {
      await run(opts);
      return { ok: true };
    } catch (err) {
      const refused = refusalOf(err);
      if (refused !== null) return refused;
      throw err;
    }
  });
}

/** Says the person sent this application themselves. */
export function markSent(call: Call, applicationId: string): Promise<Outcome<SelfSentOutcome>> {
  return send(call, (opts) => callRoute(applicationsMarkSent, { params: { applicationId } }, opts));
}

/** Takes that back. */
export function undoMarkSent(call: Call, applicationId: string): Promise<Outcome<SelfSentOutcome>> {
  return send(call, (opts) =>
    callRoute(applicationsUndoSubmit, { params: { applicationId } }, opts),
  );
}
