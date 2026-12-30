/**
 * The voice-answer state machine (T-928 design sections 2 to 4). It is pure: an event and a state go
 * in, a new state and a list of effects come out, so every interruption case is a unit test against
 * plain data and the screen only renders the state and runs the effects. Nothing here touches audio,
 * files or the clock; the native recorder, the file directory and the timers belong to the phone.
 */
import { PRACTICE_VOICE_MAX_MS } from '@autopilot/contracts';

export const MIN_ANSWER_MS = 1_000;
export const WARN_BEFORE_LIMIT_MS = 10_000;
export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
export const MIN_FREE_BYTES = 20 * 1024 * 1024;
/** Below this level (dBFS) a reading counts as silence; a take with no louder reading is silent. */
export const SILENCE_DB = -55;
/** Waits before upload retries 1, 2 and 3 (D8). */
export const UPLOAD_BACKOFF_MS = [1_000, 4_000, 10_000] as const;

export type Permission = 'granted' | 'denied' | 'undetermined';

/** What is true when Record is pressed. All three of the first must hold (D3, AC 1). */
export interface Gate {
  readonly available: boolean;
  readonly consented: boolean;
  readonly permission: Permission;
  readonly freeBytes: number;
}

/** Message keys for what the user is told; `messageText` turns one into words. */
export type MessageKey =
  | 'stopped_call'
  | 'stopped_background'
  | 'stopped_limit'
  | 'stopped_storage'
  | 'route_changed'
  | 'low_storage'
  | 'too_short'
  | 'too_large'
  | 'mic_off'
  | 'silent'
  | 'upload_retry'
  | 'voice_off'
  | 'voice_unavailable'
  | 'upload_refused'
  | 'recorder_failed';

export interface Notice {
  readonly key: MessageKey;
  readonly seconds?: number;
  readonly device?: string;
}

export function messageText(n: Notice): string {
  switch (n.key) {
    case 'stopped_call':
      return n.seconds === undefined
        ? 'Recording stopped for a call. You can send what you recorded, or record again.'
        : `Recording stopped for a call. You can send the ${String(n.seconds)} seconds you recorded, or record again.`;
    case 'stopped_background':
      return 'Recording stopped when you left the app.';
    case 'stopped_limit':
      return 'That’s the 3-minute limit. Review and send it.';
    case 'stopped_storage':
      return 'Your phone ran out of space, so recording stopped. Review what you have, or type your answer.';
    case 'route_changed':
      return `Now using ${n.device ?? 'another microphone'}`;
    case 'low_storage':
      return 'Your phone is out of space. Type your answer, or free some space.';
    case 'too_short':
      return 'That was too short to score. Record again, or type your answer.';
    case 'too_large':
      return 'That recording is too large to send. Record a shorter answer.';
    case 'mic_off':
      return 'Microphone access is off.';
    case 'silent':
      return 'We couldn’t hear anything. Check your microphone, or type your answer.';
    case 'upload_retry':
      return 'Couldn’t send. Retry.';
    case 'voice_off':
      return 'Voice answers are off. Type your answer, or turn them on first.';
    case 'voice_unavailable':
      return 'Voice answers are not available right now. Type your answer.';
    case 'upload_refused':
      return 'That recording could not be accepted. Type your answer instead.';
    case 'recorder_failed':
      return 'Recording stopped unexpectedly. Record again, or type your answer.';
  }
}

export type State =
  | { readonly phase: 'idle'; readonly notice: Notice | null; readonly voice: boolean }
  | { readonly phase: 'asking_permission' }
  | {
      readonly phase: 'recording';
      readonly startedAtMs: number;
      readonly elapsedMs: number;
      readonly warned: boolean;
      readonly heardSound: boolean;
      readonly routeChanged: boolean;
      readonly notice: Notice | null;
    }
  | { readonly phase: 'finalizing'; readonly reason: StopReason; readonly elapsedMs: number }
  | { readonly phase: 'review'; readonly durationMs: number; readonly notice: Notice | null }
  | { readonly phase: 'uploading'; readonly durationMs: number; readonly attempt: number }
  | { readonly phase: 'upload_failed'; readonly durationMs: number; readonly notice: Notice }
  | { readonly phase: 'sent' };

export type StopReason = 'user' | 'call' | 'background' | 'limit' | 'storage' | 'recorder';

export type Event =
  | { readonly type: 'record'; readonly gate: Gate; readonly nowMs: number }
  | { readonly type: 'permission_result'; readonly gate: Gate; readonly nowMs: number }
  | { readonly type: 'tick'; readonly nowMs: number; readonly levelDb: number }
  | { readonly type: 'stop' }
  | { readonly type: 'interruption'; readonly kind: 'call' | 'background' | 'storage' }
  | { readonly type: 'route_changed'; readonly device: string }
  | { readonly type: 'recorder_error' }
  | { readonly type: 'permission_revoked' }
  | { readonly type: 'consent_withdrawn' }
  | { readonly type: 'sign_out' }
  | { readonly type: 'unmount' }
  | { readonly type: 'finalized'; readonly valid: boolean; readonly sizeBytes: number }
  | { readonly type: 'send' }
  | { readonly type: 'discard' }
  | { readonly type: 'upload_result'; readonly result: UploadResult };

export type UploadResult =
  | { readonly kind: 'ok' }
  | { readonly kind: 'transient' }
  | { readonly kind: 'permanent'; readonly code?: string };

/** What the phone must do. The machine never does any of these itself. */
export type Effect =
  | { readonly type: 'ask_permission' }
  | { readonly type: 'start_recorder' }
  | { readonly type: 'stop_recorder' }
  | { readonly type: 'abort_recorder' }
  | { readonly type: 'delete_file' }
  | { readonly type: 'delete_all_files' }
  | { readonly type: 'announce'; readonly text: string }
  | { readonly type: 'upload'; readonly afterMs: number };

export interface Step {
  readonly state: State;
  readonly effects: readonly Effect[];
}

export const initial: State = { phase: 'idle', notice: null, voice: true };

const typed = (notice: Notice): State => ({ phase: 'idle', notice, voice: false });
const retry = (notice: Notice): State => ({ phase: 'idle', notice, voice: true });
const step = (state: State, ...effects: Effect[]): Step => ({ state, effects });

/** The checks before a recording may start (D3, I5). Null means go; otherwise the state to show. */
export function refusal(g: Gate): State | null {
  if (!g.available) return typed({ key: 'voice_unavailable' });
  if (!g.consented) return typed({ key: 'voice_off' });
  if (g.permission === 'denied') return typed({ key: 'mic_off' });
  if (g.freeBytes < MIN_FREE_BYTES) return typed({ key: 'low_storage' });
  return null;
}

function begin(g: Gate, nowMs: number): Step {
  if (g.permission === 'undetermined' && g.available && g.consented)
    return step({ phase: 'asking_permission' }, { type: 'ask_permission' });
  const no = refusal(g);
  if (no !== null) return step(no);
  return step(
    {
      phase: 'recording',
      startedAtMs: nowMs,
      elapsedMs: 0,
      warned: false,
      heardSound: false,
      routeChanged: false,
      notice: null,
    },
    { type: 'start_recorder' },
    { type: 'announce', text: 'Recording started' },
  );
}

const STOP_NOTICE: Record<Exclude<StopReason, 'user' | 'recorder'>, (s: number) => Notice> = {
  call: (seconds) => ({ key: 'stopped_call', seconds }),
  background: () => ({ key: 'stopped_background' }),
  limit: () => ({ key: 'stopped_limit' }),
  storage: () => ({ key: 'stopped_storage' }),
};

function stopping(s: Extract<State, { phase: 'recording' }>, reason: StopReason): Step {
  return step(
    { phase: 'finalizing', reason, elapsedMs: s.elapsedMs },
    { type: 'stop_recorder' },
    { type: 'announce', text: 'Recording stopped' },
  );
}

/** After the recorder has written its file: a usable answer, or a clear way forward (section 4). */
function finalized(
  s: Extract<State, { phase: 'finalizing' }>,
  valid: boolean,
  bytes: number,
): Step {
  const seconds = Math.round(s.elapsedMs / 1000);
  const drop = (notice: Notice, voice: boolean): Step =>
    step(voice ? retry(notice) : typed(notice), { type: 'delete_file' });
  if (!valid || s.elapsedMs < MIN_ANSWER_MS) {
    if (s.reason === 'storage') return drop({ key: 'low_storage' }, false);
    return drop({ key: s.reason === 'recorder' ? 'recorder_failed' : 'too_short' }, true);
  }
  if (bytes > MAX_UPLOAD_BYTES) return drop({ key: 'too_large' }, true);
  const notice =
    s.reason === 'user' || s.reason === 'recorder' ? null : STOP_NOTICE[s.reason](seconds);
  return step({ phase: 'review', durationMs: s.elapsedMs, notice });
}

function tick(s: Extract<State, { phase: 'recording' }>, nowMs: number, db: number): Step {
  const elapsedMs = Math.min(nowMs - s.startedAtMs, PRACTICE_VOICE_MAX_MS);
  const next = { ...s, elapsedMs, heardSound: s.heardSound || db > SILENCE_DB };
  if (elapsedMs >= PRACTICE_VOICE_MAX_MS) return stopping(next, 'limit');
  if (!s.warned && elapsedMs >= PRACTICE_VOICE_MAX_MS - WARN_BEFORE_LIMIT_MS)
    return step({ ...next, warned: true }, { type: 'announce', text: '10 seconds left' });
  return step(next);
}

function uploadResult(s: Extract<State, { phase: 'uploading' }>, r: UploadResult): Step {
  if (r.kind === 'ok') return step({ phase: 'sent' }, { type: 'delete_file' });
  if (r.kind === 'transient') {
    if (s.attempt < UPLOAD_BACKOFF_MS.length)
      return step(
        { ...s, attempt: s.attempt + 1 },
        { type: 'upload', afterMs: UPLOAD_BACKOFF_MS[s.attempt] ?? 0 },
      );
    return step({
      phase: 'upload_failed',
      durationMs: s.durationMs,
      notice: { key: 'upload_retry' },
    });
  }
  const key: MessageKey =
    r.code === 'voice_consent_required'
      ? 'voice_off'
      : r.code === 'voice_unavailable'
        ? 'voice_unavailable'
        : 'upload_refused';
  return step(typed({ key }), { type: 'delete_file' });
}

/** Whether a failed upload is worth another try (D8): network trouble and 5xx are, anything else is not. */
export function classifyUploadFailure(f: {
  readonly status?: number;
  readonly network?: boolean;
}): 'transient' | 'permanent' {
  if (f.network === true) return 'transient';
  return f.status !== undefined && f.status >= 500 ? 'transient' : 'permanent';
}

/** One move of the machine. Unknown events for a phase change nothing. */
export function reduce(state: State, e: Event): Step {
  switch (e.type) {
    case 'record':
      return state.phase === 'idle' ? begin(e.gate, e.nowMs) : step(state);
    case 'permission_result':
      return state.phase === 'asking_permission' ? begin(e.gate, e.nowMs) : step(state);
    case 'sign_out':
      return step(initial, { type: 'abort_recorder' }, { type: 'delete_all_files' });
    case 'unmount':
      return step(initial, { type: 'abort_recorder' }, { type: 'delete_all_files' });
    case 'discard':
      return state.phase === 'review' || state.phase === 'upload_failed'
        ? step(initial, { type: 'delete_file' })
        : step(state);
    case 'send':
      return state.phase === 'review' || state.phase === 'upload_failed'
        ? step(
            { phase: 'uploading', durationMs: state.durationMs, attempt: 0 },
            { type: 'upload', afterMs: 0 },
          )
        : step(state);
    case 'upload_result':
      return state.phase === 'uploading' ? uploadResult(state, e.result) : step(state);
    case 'finalized':
      return state.phase === 'finalizing' ? finalized(state, e.valid, e.sizeBytes) : step(state);
    default:
      return state.phase === 'recording' ? whileRecording(state, e) : stopWhenIdleOrOther(state, e);
  }
}

function whileRecording(s: Extract<State, { phase: 'recording' }>, e: Event): Step {
  switch (e.type) {
    case 'tick':
      return tick(s, e.nowMs, e.levelDb);
    case 'stop':
      return silentTake(s) ?? stopping(s, 'user');
    case 'interruption':
      return silentTake(s) ?? stopping(s, e.kind);
    case 'route_changed':
      return step({ ...s, routeChanged: true, notice: { key: 'route_changed', device: e.device } });
    case 'recorder_error':
      // After a route change the recorder failing is the same as being interrupted (I2).
      return stopping(s, s.routeChanged ? 'call' : 'recorder');
    case 'permission_revoked':
      return step(typed({ key: 'mic_off' }), { type: 'abort_recorder' }, { type: 'delete_file' });
    case 'consent_withdrawn':
      return step(typed({ key: 'voice_off' }), { type: 'abort_recorder' }, { type: 'delete_file' });
    default:
      return step(s);
  }
}

/** A take with no sound in it is not worth sending, whatever stopped it (I9). */
function silentTake(s: Extract<State, { phase: 'recording' }>): Step | null {
  if (s.elapsedMs < MIN_ANSWER_MS || s.heardSound) return null;
  return step(retry({ key: 'silent' }), { type: 'abort_recorder' }, { type: 'delete_file' });
}

/** Events that matter outside recording: withdrawn consent or a revoked permission stop voice (I8, I13). */
function stopWhenIdleOrOther(s: State, e: Event): Step {
  if (e.type === 'consent_withdrawn' || e.type === 'permission_revoked') {
    const key = e.type === 'consent_withdrawn' ? 'voice_off' : 'mic_off';
    const hasFile = ['review', 'upload_failed', 'finalizing', 'uploading'].includes(s.phase);
    return step(typed({ key }), ...(hasFile ? [{ type: 'delete_file' } as const] : []));
  }
  return step(s);
}
