/**
 * Runs the voice-answer machine on the phone (T-928 section 4). The machine decides; this file does
 * what it says: it reads the gate, starts and stops the recorder, ticks every 250 ms, turns the
 * app leaving the foreground into an interruption, deletes files and starts the upload. Everything
 * it touches comes in through `VoiceDeps`, so a test drives it with fakes and no audio.
 */
import {
  initial,
  reduce,
  type Effect,
  type Event,
  type Gate,
  type State,
  type UploadResult,
} from '@autopilot/app-client/practice';
import {
  freeRecordingBytes,
  newRecordingTarget,
  recordingBytes,
  removeRecording,
  sweepRecordings,
  type RecordingDeps,
} from '../security/recording';
import type { AudioPort, TakeRecorder } from '../security/recorder-native';

export type ForegroundState = 'active' | 'background' | 'inactive';

/** Short `inactive` blips, such as Control Center, are not a stop (I3). */
export const BACKGROUND_GRACE_MS = 1_000;
export const TICK_MS = 250;
/** A reading before the recorder has produced one counts as silence. */
const NO_READING_DB = -160;

export interface VoiceDeps {
  readonly audio: AudioPort;
  readonly files: RecordingDeps;
  readonly now: () => number;
  /** Whether the server offers voice and the person has agreed (D3); permission is read here. */
  readonly serverGate: () => { readonly available: boolean; readonly consented: boolean };
  readonly announce: (text: string) => void;
  /** Calls `fn` every `ms` until the returned function is called. */
  readonly every: (fn: () => void, ms: number) => () => void;
  /** Calls `fn` once after `ms` unless the returned function is called first. */
  readonly after: (fn: () => void, ms: number) => () => void;
  readonly foreground: (listener: (s: ForegroundState) => void) => () => void;
  /** The upload of the current take (D7, D8). The caller maps its failures to an UploadResult. */
  readonly upload: (take: {
    readonly uri: string;
    readonly durationMs: number;
  }) => Promise<UploadResult>;
}

export interface VoiceController {
  state(): State;
  subscribe(listener: (s: State) => void): () => void;
  record(): Promise<void>;
  stop(): void;
  send(): void;
  discard(): void;
  /** Voice consent was withdrawn elsewhere (I13). */
  consentWithdrawn(): void;
  /** The microphone permission was found off (I8). */
  permissionRevoked(): void;
  /** The screen is going away (D6). */
  unmount(): Promise<void>;
  /** The session ended (I14). */
  signOut(): void;
}

export function createVoiceController(deps: VoiceDeps): VoiceController {
  return new Controller(deps);
}

class Controller implements VoiceController {
  private current: State = initial;
  private take: TakeRecorder | null = null;
  private takeName: string | null = null;
  private stopTick: (() => void) | null = null;
  private cancelBackground: (() => void) | null = null;
  private cancelUpload: (() => void) | null = null;
  private releaseSession: (() => Promise<void>) | null = null;
  private unmounted = false;
  private readonly listeners = new Set<(s: State) => void>();
  private readonly unsubscribeForeground: () => void;

  constructor(private readonly deps: VoiceDeps) {
    this.unsubscribeForeground = deps.foreground((s) => {
      this.onForeground(s);
    });
    void deps.audio.enterSession().then((release) => {
      if (this.unmounted) void release();
      else this.releaseSession = release;
    });
  }

  state = (): State => this.current;

  subscribe(listener: (s: State) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async record(): Promise<void> {
    this.dispatch({ type: 'record', gate: await this.gate(), nowMs: this.deps.now() });
  }

  stop = (): void => {
    this.dispatch({ type: 'stop' });
  };
  send = (): void => {
    this.dispatch({ type: 'send' });
  };
  discard = (): void => {
    this.dispatch({ type: 'discard' });
  };
  consentWithdrawn = (): void => {
    this.dispatch({ type: 'consent_withdrawn' });
  };
  permissionRevoked = (): void => {
    this.dispatch({ type: 'permission_revoked' });
  };
  signOut = (): void => {
    this.dispatch({ type: 'sign_out' });
  };

  async unmount(): Promise<void> {
    this.unmounted = true;
    this.dispatch({ type: 'unmount' });
    this.cancelBackground?.();
    this.cancelUpload?.();
    this.unsubscribeForeground();
    this.listeners.clear();
    const release = this.releaseSession;
    this.releaseSession = null;
    await release?.();
  }

  private async gate(): Promise<Gate> {
    return {
      ...this.deps.serverGate(),
      permission: await this.deps.audio.getPermission(),
      freeBytes: freeRecordingBytes(this.deps.files),
    };
  }

  private dispatch(e: Event): void {
    const step = reduce(this.current, e);
    this.current = step.state;
    for (const l of this.listeners) l(this.current);
    for (const effect of step.effects) void this.run(effect);
  }

  /** Locked, backgrounded or switched away: stop while the file is still readable (I3, I4). */
  private onForeground(s: ForegroundState): void {
    this.cancelBackground?.();
    this.cancelBackground = null;
    if (s === 'active' || this.current.phase !== 'recording') return;
    this.cancelBackground = this.deps.after(() => {
      this.dispatch({ type: 'interruption', kind: 'background' });
    }, BACKGROUND_GRACE_MS);
  }

  private clearTake(): void {
    this.stopTick?.();
    this.stopTick = null;
    this.take = null;
  }

  private deleteTake(trigger: 'discarded' | 'upload_done' | 'upload_failed_for_good'): void {
    if (this.takeName !== null) removeRecording(this.takeName, trigger, this.deps.files);
    this.takeName = null;
  }

  private async run(effect: Effect): Promise<void> {
    switch (effect.type) {
      case 'ask_permission': {
        const permission = await this.deps.audio.requestPermission();
        const gate = { ...(await this.gate()), permission };
        this.dispatch({ type: 'permission_result', gate, nowMs: this.deps.now() });
        return;
      }
      case 'start_recorder':
        return this.start();
      case 'stop_recorder':
        return this.finish();
      case 'abort_recorder': {
        const rec = this.take;
        this.clearTake();
        await rec?.abort();
        return;
      }
      case 'delete_file':
        this.deleteTake('discarded');
        return;
      case 'delete_all_files':
        sweepRecordings('sign_out', this.deps.files);
        this.takeName = null;
        return;
      case 'announce':
        this.deps.announce(effect.text);
        return;
      case 'upload':
        return this.upload(effect.afterMs);
    }
  }

  private async start(): Promise<void> {
    const { audio, files } = this.deps;
    const target = newRecordingTarget(files);
    this.takeName = target.name;
    try {
      const callbacks = {
        onError: () => {
          this.dispatch({ type: 'recorder_error' });
        },
        onEndedByOs: () => {
          this.dispatch({ type: 'interruption', kind: 'call' });
        },
      };
      const rec = await audio.start(target.name.replace(/\.m4a$/u, ''), callbacks);
      if (rec.uri !== null && !rec.uri.endsWith(`/${target.name}`)) {
        // The library wrote somewhere we did not ask: nothing is kept, and nothing is sent.
        await rec.abort();
        sweepRecordings('discarded', files);
        throw new Error('unexpected recording location');
      }
      this.take = rec;
      this.stopTick = this.deps.every(() => {
        const levelDb = rec.levelDb() ?? NO_READING_DB;
        this.dispatch({ type: 'tick', nowMs: this.deps.now(), levelDb });
      }, TICK_MS);
    } catch {
      this.dispatch({ type: 'recorder_error' });
    }
  }

  private async finish(): Promise<void> {
    const rec = this.take;
    this.clearTake();
    let ok = false;
    try {
      if (rec !== null) {
        await rec.stop();
        ok = true;
      }
    } catch {
      ok = false;
    }
    const name = this.takeName;
    const size = ok && name !== null ? recordingBytes(name, this.deps.files) : null;
    this.dispatch({ type: 'finalized', valid: size !== null && size > 0, sizeBytes: size ?? 0 });
  }

  private upload(afterMs: number): Promise<void> {
    return new Promise((resolve) => {
      this.cancelUpload = this.deps.after(() => {
        void this.sendTake().then(resolve);
      }, afterMs);
    });
  }

  private async sendTake(): Promise<void> {
    const name = this.takeName;
    if (name === null) return;
    const durationMs = this.current.phase === 'uploading' ? this.current.durationMs : 0;
    let result: UploadResult;
    try {
      result = await this.deps.upload({ uri: this.deps.files.store.uriOf(name), durationMs });
    } catch {
      result = { kind: 'transient' };
    }
    this.dispatch({ type: 'upload_result', result });
    if (result.kind === 'ok') this.deleteTake('upload_done');
    if (result.kind === 'permanent') this.deleteTake('upload_failed_for_good');
  }
}
