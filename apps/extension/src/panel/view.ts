/**
 * The side panel's view model (T-408 §4). Pure: background replies in, what to show out.
 * Every reply is parsed here, so a malformed reply shows a fixed message, never its own text.
 * The DOM binder (`panel.ts`) writes these strings with `textContent` only: nothing here is HTML.
 */
import { z } from 'zod';

export const StateReply = z.object({
  paired: z.boolean(),
  prefs: z.object({ autoFillOnOpen: z.boolean() }),
});
export type StateReply = z.infer<typeof StateReply>;

const PairReply = z.union([
  z.object({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), reason: z.string().max(40) }),
]);
const FillReply = z.object({ ok: z.boolean() });
const SaveReply = z.object({ saved: z.boolean(), error: z.string().max(40).optional() });

export interface PanelView {
  readonly paired: boolean;
  readonly autoFillOnOpen: boolean;
  /** One short status line; always one of the fixed strings below. */
  readonly status: string;
}

export const MESSAGES = {
  loading: 'Loading…',
  unpaired: 'Connect Autopilot to your account to fill applications you approved.',
  ready: 'Open an application you approved, then press Fill this page. You press Submit.',
  paired: 'Connected.',
  pairCancelled: 'Connecting was cancelled.',
  pairFailed: 'Could not connect. Try again from the Autopilot app.',
  disconnected: 'Disconnected from this browser.',
  fillStarted: 'Filling. Fields that need you are marked on the page.',
  fillFailed: 'This page cannot be filled. Open the application page on a supported site.',
  noTab: 'No page to act on.',
  saved: 'Saved to your jobs.',
  saveNoPage: 'Open a job posting on a supported site to save it.',
  saveNotPaired: 'Connect first to save jobs.',
  saveFailed: 'Could not save this job.',
  failed: 'Something went wrong. Try again.',
  outdated:
    'This version of the extension is no longer supported. Update it to keep using Autopilot.',
} as const;

export function viewOfState(raw: unknown): PanelView {
  const s = StateReply.safeParse(raw);
  if (!s.success) return { paired: false, autoFillOnOpen: false, status: MESSAGES.failed };
  return {
    paired: s.data.paired,
    autoFillOnOpen: s.data.prefs.autoFillOnOpen,
    status: s.data.paired ? MESSAGES.ready : MESSAGES.unpaired,
  };
}

export function statusOfPair(raw: unknown): string {
  const r = PairReply.safeParse(raw);
  if (!r.success) return MESSAGES.pairFailed;
  if (r.data.ok) return MESSAGES.paired;
  if (r.data.reason === 'outdated') return MESSAGES.outdated;
  return r.data.reason === 'cancelled' ? MESSAGES.pairCancelled : MESSAGES.pairFailed;
}

export function statusOfFill(raw: unknown): string {
  const r = FillReply.safeParse(raw);
  return r.success && r.data.ok ? MESSAGES.fillStarted : MESSAGES.fillFailed;
}

export function statusOfSave(raw: unknown): string {
  const r = SaveReply.safeParse(raw);
  if (!r.success) return MESSAGES.saveFailed;
  if (r.data.saved) return MESSAGES.saved;
  if (r.data.error === 'not_paired') return MESSAGES.saveNotPaired;
  if (r.data.error === 'outdated') return MESSAGES.outdated;
  if (r.data.error === 'no_application') return MESSAGES.saveNoPage;
  return MESSAGES.saveFailed;
}
