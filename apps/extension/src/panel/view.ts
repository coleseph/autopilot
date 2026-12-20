/**
 * The side panel's view model (T-408 §4). Pure: background replies in, what to show out.
 * Every reply is parsed here, so a malformed reply shows a fixed message, never its own text.
 * The DOM binder (`panel.ts`) writes these strings with `textContent` only: nothing here is HTML.
 */
import { z } from 'zod';

export const PairingStateName = z.enum(['never_paired', 'session_ended', 'revoked', 'paired']);
export type PairingStateName = z.infer<typeof PairingStateName>;

export const StateReply = z.object({
  paired: z.boolean(),
  prefs: z.object({ autoFillOnOpen: z.boolean() }),
  /** Why the extension is (not) paired (T-726 §3.2). Absent from an older background: derived from `paired`. */
  pairing: z
    .object({ state: PairingStateName, deviceLabel: z.string().max(80).optional() })
    .optional(),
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
  readonly pairing: PairingStateName;
  /** The one primary button while not paired. */
  readonly connectLabel: string;
  readonly autoFillOnOpen: boolean;
  /** One short status line; always one of the fixed strings below. */
  readonly status: string;
}

export const MESSAGES = {
  loading: 'Loading…',
  unpaired: 'Connect Autopilot to your account to fill applications.',
  sessionEnded:
    "You're signed out of the extension because the browser restarted. This keeps your account safe if someone copies your browser profile.",
  revoked:
    'This browser was disconnected from your account, from the web app or after a security check.',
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

const NOT_PAIRED: Record<
  Exclude<PairingStateName, 'paired'>,
  { readonly status: string; readonly connectLabel: string }
> = {
  never_paired: { status: MESSAGES.unpaired, connectLabel: 'Connect' },
  session_ended: { status: MESSAGES.sessionEnded, connectLabel: 'Reconnect' },
  revoked: { status: MESSAGES.revoked, connectLabel: 'Reconnect' },
};

export function viewOfState(raw: unknown): PanelView {
  const s = StateReply.safeParse(raw);
  if (!s.success) {
    return {
      paired: false,
      pairing: 'never_paired',
      connectLabel: 'Connect',
      autoFillOnOpen: false,
      status: MESSAGES.failed,
    };
  }
  // `paired` is what the tokens say; a pairing name that disagrees with it never shows "paired".
  const name: PairingStateName = s.data.paired
    ? 'paired'
    : s.data.pairing === undefined || s.data.pairing.state === 'paired'
      ? 'never_paired'
      : s.data.pairing.state;
  const autoFillOnOpen = s.data.prefs.autoFillOnOpen;
  if (name === 'paired') {
    return {
      paired: true,
      pairing: name,
      connectLabel: 'Connect',
      autoFillOnOpen,
      status: MESSAGES.ready,
    };
  }
  return { paired: false, pairing: name, autoFillOnOpen, ...NOT_PAIRED[name] };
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
