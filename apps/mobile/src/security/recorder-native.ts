/**
 * The phone's microphone for practice answers (T-928 D1, D3, D5, D11). This is the only file that
 * imports expo-audio. It exposes a small port, so the controller and its tests never see the
 * library, and it writes only to the file name that recording.ts hands it.
 */
import { AudioModule, IOSOutputFormat, AudioQuality, type RecordingOptions } from 'expo-audio';
import type { Permission } from '@autopilot/app-client/practice';

/** What the controller can ask of a recorder. */
export interface TakeRecorder {
  /** The file the library actually opened, once recording has started. */
  readonly uri: string | null;
  /** The latest metering reading in dBFS, or null before there is one (I9). */
  levelDb(): number | null;
  /** Milliseconds recorded so far. */
  elapsedMs(): number;
  /** Dismisses the take's recorder; the file is left for recording.ts to delete. */
  stop(): Promise<{ durationMs: number }>;
  /** Stops without caring about the result. Never throws. */
  abort(): Promise<void>;
}

export interface TakeCallbacks {
  /** The recorder reported an error. */
  onError(): void;
  /** The recorder ended by itself: a call, Siri or another app took the audio (I1). */
  onEndedByOs(): void;
}

export interface AudioPort {
  getPermission(): Promise<Permission>;
  requestPermission(): Promise<Permission>;
  /** Sets the audio session for recording (D11); returns a release function for unmount. */
  enterSession(): Promise<() => Promise<void>>;
  /** Starts a take that writes the file `<fileName>.m4a` in the recorder's cache directory. */
  start(fileName: string, callbacks: TakeCallbacks): Promise<TakeRecorder>;
}

/** AAC-LC in MPEG-4, mono, 16 kHz, 32 kbps (D1), with metering for the silence check (I9). */
export function takeOptions(fileName: string): RecordingOptions {
  return {
    directory: 'cache',
    fileName,
    extension: '.m4a',
    sampleRate: 16_000,
    numberOfChannels: 1,
    bitRate: 32_000,
    isMeteringEnabled: true,
    android: { extension: '.m4a', outputFormat: 'mpeg4', audioEncoder: 'aac', sampleRate: 16_000 },
    ios: {
      extension: '.m4a',
      outputFormat: IOSOutputFormat.MPEG4AAC,
      audioQuality: AudioQuality.MEDIUM,
      sampleRate: 16_000,
    },
    web: {},
  };
}

const toPermission = (r: { granted: boolean; canAskAgain: boolean }): Permission =>
  r.granted ? 'granted' : r.canAskAgain ? 'undetermined' : 'denied';

async function startTake(fileName: string, cb: TakeCallbacks): Promise<TakeRecorder> {
  const recorder = new AudioModule.AudioRecorder(takeOptions(fileName));
  const sub = recorder.addListener('recordingStatusUpdate', (s) => {
    if (s.hasError) cb.onError();
    else if (s.isFinished) cb.onEndedByOs();
  });
  let ended = false;
  const end = async () => {
    if (ended) return;
    ended = true;
    sub.remove();
    await recorder.stop();
  };
  try {
    await recorder.prepareToRecordAsync();
    recorder.record();
  } catch (e) {
    ended = true;
    sub.remove();
    throw e;
  }
  return {
    get uri() {
      return recorder.uri;
    },
    levelDb: () => recorder.getStatus().metering ?? null,
    elapsedMs: () => recorder.getStatus().durationMillis,
    async stop() {
      const durationMs = recorder.getStatus().durationMillis;
      await end();
      return { durationMs };
    },
    async abort() {
      try {
        await end();
      } catch {
        // The take is being thrown away anyway.
      }
    },
  };
}

/** The real port. Any library failure is a rejected promise the caller maps to a message. */
export function expoAudioPort(): AudioPort {
  return {
    async getPermission() {
      return toPermission(await AudioModule.getRecordingPermissionsAsync());
    },
    async requestPermission() {
      const r = await AudioModule.requestRecordingPermissionsAsync();
      return r.granted ? 'granted' : 'denied';
    },
    async enterSession() {
      // No background recording (D5): allowsBackgroundRecording stays false.
      await AudioModule.setAudioModeAsync({
        allowsRecording: true,
        playsInSilentMode: true,
        shouldPlayInBackground: false,
        allowsBackgroundRecording: false,
      });
      return async () => {
        await AudioModule.setAudioModeAsync({ allowsRecording: false });
      };
    },
    start: startTake,
  };
}
