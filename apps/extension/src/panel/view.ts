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
  /** The API refused this build as too old (CO-8); absent otherwise. */
  outdated: z.boolean().optional(),
});
export type StateReply = z.infer<typeof StateReply>;

const PairReply = z.union([
  z.object({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), reason: z.string().max(40) }),
]);
const FillReply = z.object({
  ok: z.boolean(),
  reason: z.string().max(40).optional(),
  choose: z
    .array(
      z.object({
        frameId: z.number().int().nonnegative(),
        ats: z.string().max(20),
        host: z.string().max(253).optional(),
      }),
    )
    .max(20)
    .optional(),
});
const SaveReply = z.object({ saved: z.boolean(), error: z.string().max(40).optional() });

export interface PanelView {
  readonly paired: boolean;
  readonly pairing: PairingStateName;
  /** The one primary button while not paired. */
  readonly connectLabel: string;
  readonly autoFillOnOpen: boolean;
  /** One short status line; always one of the fixed strings below. */
  readonly status: string;
  /** Set only when the API retired this build: the panel shows the update message and no actions. */
  readonly outdated?: true;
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
  chooseForm: 'This page has more than one application form. Pick the one to fill:',
  nestedFrame: 'This form sits inside another frame, so Autopilot will not fill it.',
  hiddenEmbedder: 'This page hides where it is embedded, so Autopilot will not fill the form.',
  insecureEmbedder:
    'This form is embedded in a page that is not secure, so Autopilot will not fill it.',
  blockedEmbedder: 'Autopilot does not fill forms embedded on this site.',
  adapterInAdapter: 'Open the application page itself to fill it.',
  frameTooSmall: 'This form is shown too small to fill safely. Open the application page itself.',
  notVisible: 'Scroll the application form into view, then try again.',
  outdated:
    'This version of the extension is no longer supported. Update it to keep using Autopilot.',
  openedJob: 'Opened the job in a new tab. Fill it there, then press Submit yourself.',
  openFromWeb: 'Open this one from the web app.',
  openNotReady: 'That application is no longer ready. Check it in the web app.',
  openFailed: 'Could not open that job. Try again.',
  reviewFirst: 'Review and approve this application first.',
  reviewOpened: 'Opened the review page. Come back to fill once you approve it.',
  reviewFailed: 'Could not open the review page. Open it from the web app.',
  sendingOn: 'Automatic sending is on.',
  sendingNow:
    'Automatic sending is on. This browser is sending an application now, in the tab group named Autopilot.',
  sendingPaused: 'Automatic sending is paused until you read the new wording in Settings.',
  sendingOff: 'Automatic sending is off. You review every application.',
  sendingLast:
    'Automatic sending is off. An application that was already being sent may still finish.',
  sendingUnknown: 'Could not check automatic sending. Open Settings in the web app.',
  stopped:
    'Automatic sending is off. Applications waiting to be sent are back in your review list.',
  stoppedWithSending:
    'Automatic sending is off. An application that was already being sent will finish.',
  stopFailed: 'Could not stop automatic sending. Try again, or stop it in the web app.',
} as const;

/** One ready job as the panel shows it (T-732 §5). Text from the API, written with textContent. */
export interface ReadyLine {
  readonly applicationId: string;
  readonly label: string;
  readonly openable: boolean;
}

const ReadyReplySchema = z.object({
  items: z
    .array(
      z.object({
        applicationId: z.uuid(),
        title: z.string().max(200),
        company: z.string().max(200),
        openable: z.boolean(),
      }),
    )
    .max(50),
});
const OpenReplySchema = z.union([
  z.object({ opened: z.literal(true) }),
  z.object({ opened: z.literal(false), error: z.string().max(40) }),
]);

/** The ready list, oldest approval first; empty for a malformed or failed reply. */
export function readyOf(raw: unknown): ReadyLine[] {
  const r = ReadyReplySchema.safeParse(raw);
  if (!r.success) return [];
  return r.data.items.map((i) => ({
    applicationId: i.applicationId,
    label: i.company === '' ? i.title : `${i.title}, ${i.company}`,
    openable: i.openable,
  }));
}

export function statusOfOpen(raw: unknown): string {
  const r = OpenReplySchema.safeParse(raw);
  if (!r.success) return MESSAGES.openFailed;
  if (r.data.opened) return MESSAGES.openedJob;
  if (r.data.error === 'outdated') return MESSAGES.outdated;
  if (r.data.error === 'not_ready') return MESSAGES.openNotReady;
  if (r.data.error === 'unsupported') return MESSAGES.openFromWeb;
  return MESSAGES.openFailed;
}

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
  if (s.data.outdated === true) {
    return {
      paired: name === 'paired',
      pairing: name,
      connectLabel: name === 'paired' ? 'Connect' : NOT_PAIRED[name].connectLabel,
      autoFillOnOpen,
      status: MESSAGES.outdated,
      outdated: true,
    };
  }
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

const FILL_REFUSALS: Readonly<Record<string, string>> = {
  nested_frame: MESSAGES.nestedFrame,
  hidden_embedder: MESSAGES.hiddenEmbedder,
  insecure_embedder: MESSAGES.insecureEmbedder,
  blocked_embedder: MESSAGES.blockedEmbedder,
  adapter_in_adapter: MESSAGES.adapterInAdapter,
  frame_too_small: MESSAGES.frameTooSmall,
  not_visible: MESSAGES.notVisible,
};

export function statusOfFill(raw: unknown): string {
  const r = FillReply.safeParse(raw);
  if (!r.success) return MESSAGES.fillFailed;
  if (r.data.ok) return MESSAGES.fillStarted;
  if (r.data.reason === 'outdated') return MESSAGES.outdated;
  if (r.data.choose !== undefined && r.data.choose.length > 1) return MESSAGES.chooseForm;
  const refusal = r.data.reason === undefined ? undefined : FILL_REFUSALS[r.data.reason];
  return refusal ?? MESSAGES.fillFailed;
}

export interface FormChoice {
  readonly frameId: number;
  /** Fixed label; the embedder is a hostname the background validated, written as text only. */
  readonly label: string;
}

/** The forms to pick from when a tab has more than one (T-726 §2.3.6). Empty otherwise. */
export function choicesOfFill(raw: unknown): FormChoice[] {
  const r = FillReply.safeParse(raw);
  if (!r.success || r.data.ok || r.data.choose === undefined || r.data.choose.length < 2) return [];
  return r.data.choose.map((c) => ({
    frameId: c.frameId,
    label:
      c.host === undefined
        ? 'The application page itself'
        : `${c.ats[0]?.toUpperCase() ?? ''}${c.ats.slice(1)} form on ${c.host}`,
  }));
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

const OpenReviewReply = z.union([
  z.strictObject({ ok: z.literal(true) }),
  z.strictObject({ error: z.string().max(40) }),
]);

/** What "Review on the web" says after the background answers. */
export function statusOfReview(raw: unknown): string {
  const r = OpenReviewReply.safeParse(raw);
  return r.success && 'ok' in r.data ? MESSAGES.reviewOpened : MESSAGES.reviewFailed;
}

const SendingReplySchema = z.union([
  z.object({ sending: z.enum(['on', 'paused', 'off']), now: z.literal(true).optional() }),
  z.object({ error: z.string().max(40) }),
]);

/** The send approval line and whether the Stop button shows (only while it is on). A malformed reply shows a fixed message. */
export function sendingOf(raw: unknown): { readonly text: string; readonly canStop: boolean } {
  const r = SendingReplySchema.safeParse(raw);
  if (!r.success || 'error' in r.data) return { text: MESSAGES.sendingUnknown, canStop: false };
  if (r.data.sending === 'on')
    return { text: r.data.now === true ? MESSAGES.sendingNow : MESSAGES.sendingOn, canStop: true };
  return {
    text:
      r.data.sending === 'paused'
        ? MESSAGES.sendingPaused
        : r.data.now === true
          ? MESSAGES.sendingLast
          : MESSAGES.sendingOff,
    canStop: false,
  };
}

const StopReplySchema = z.union([
  z.object({ stopped: z.literal(true), alreadySending: z.number().int().min(0).max(1000) }),
  z.object({ stopped: z.literal(false), error: z.string().max(40) }),
]);

export function statusOfStop(raw: unknown): string {
  const r = StopReplySchema.safeParse(raw);
  if (!r.success) return MESSAGES.stopFailed;
  if (r.data.stopped)
    return r.data.alreadySending > 0 ? MESSAGES.stoppedWithSending : MESSAGES.stopped;
  // Nothing active means it is already off, which is what the person asked for.
  return r.data.error === 'nothing_active' ? MESSAGES.sendingOff : MESSAGES.stopFailed;
}
