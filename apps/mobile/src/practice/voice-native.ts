/**
 * The real deps behind the voice controller (T-928 part 3b): the expo-audio port, the practice
 * directory, the app state, timers, and the upload that goes through the API's own signed headers.
 * Kept apart from voice-controller.ts so its tests load no native module.
 */
import { AccessibilityInfo, AppState } from 'react-native';
import { fetch as expoFetch } from 'expo/fetch';
import type { Call } from '@autopilot/app-client';
import { submitVoice, type UploadResult } from '@autopilot/app-client/practice';
import { expoAudioPort } from '../security/recorder-native';
import { appRecordingDeps, readRecordingBytes } from '../security/recording';
import { createVoiceController, type VoiceController, type VoiceDeps } from './voice-controller';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** What the API said about a failed answer decides if a retry can help (D8). */
function resultOf(out: Awaited<ReturnType<typeof submitVoice>>): UploadResult {
  if (out.ok) return { kind: 'ok' };
  return out.reason === 'unavailable'
    ? { kind: 'transient' }
    : { kind: 'permanent', code: out.reason };
}

/** The controller for one session, with the real microphone and the real upload. */
export function realVoiceController(
  call: Call,
  sessionId: string,
  gate: () => { available: boolean; consented: boolean },
): VoiceController {
  const deps: VoiceDeps = {
    audio: expoAudioPort(),
    files: appRecordingDeps(),
    now: () => Date.now(),
    serverGate: gate,
    announce: (text) => {
      AccessibilityInfo.announceForAccessibility(text);
    },
    every: (fn, ms) => {
      const id = setInterval(fn, ms);
      return () => {
        clearInterval(id);
      };
    },
    after: (fn, ms) => {
      const id = setTimeout(fn, ms);
      return () => {
        clearTimeout(id);
      };
    },
    foreground: (listener) => {
      const sub = AppState.addEventListener('change', (s) => {
        listener(s === 'active' ? 'active' : s === 'background' ? 'background' : 'inactive');
      });
      return () => {
        sub.remove();
      };
    },
    upload: async ({ uri, durationMs }) => {
      const bytes = await readRecordingBytes(uri);
      const out = await submitVoice(
        call,
        sessionId,
        { bytes, contentType: 'audio/mp4', durationMs },
        {
          clock: { now: () => Date.now(), sleep },
          // The API's own headers, unchanged: the app adds none and drops none (D7).
          put: async (target, body) => {
            const res = await expoFetch(target.uploadUrl, {
              method: 'PUT',
              headers: { ...target.uploadHeaders },
              body: body as unknown as BodyInit,
            });
            return res.ok;
          },
        },
      );
      return resultOf(out);
    },
  };
  return createVoiceController(deps);
}
