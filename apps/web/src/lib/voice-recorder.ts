/**
 * Pure rules for the browser recorder (T-602 part 4b). The component only wires these to
 * MediaRecorder, so the limits and the wording are testable without a microphone.
 */
export const MAX_ANSWER_SECONDS = 180;
export const MIN_ANSWER_SECONDS = 5;
/** 180 s of Opus is about 1.5 MB; the cap stops anything else from being sent. */
export const MAX_AUDIO_BYTES = 8 * 1024 * 1024;

/** The first recording type this browser can make and the file policy takes. */
export function pickMimeType(isSupported: (type: string) => boolean): string | null {
  for (const t of ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'])
    if (isSupported(t)) return t;
  return null;
}

export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(total / 60))}:${String(total % 60).padStart(2, '0')}`;
}

export type RecorderStatus = 'idle' | 'recording' | 'recorded' | 'sending';

export type MicProblem = 'denied' | 'no_device' | 'unsupported' | 'failed';

export function micProblem(err: unknown): MicProblem {
  const name = err instanceof Error ? err.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'denied';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'no_device';
  return 'failed';
}

export const MIC_TEXT: Readonly<Record<MicProblem, string>> = {
  denied:
    'The microphone is blocked for this site. Allow it in your browser settings, or type your answer instead.',
  no_device: 'No microphone was found. Plug one in, or type your answer instead.',
  unsupported: 'This browser cannot record audio. Type your answer instead.',
  failed: 'The recording did not work. Try again, or type your answer instead.',
};

export const RETENTION_NOTE = 'Recordings are deleted after transcription, within 24 hours.';

/**
 * Reads a request body with a running byte count and gives up at `max`, so a chunked upload with
 * no content-length cannot fill memory. Returns null when the body is larger than `max`.
 */
export async function readLimited(
  body: ReadableStream<Uint8Array> | null,
  max: number,
): Promise<Uint8Array | null> {
  if (body === null) return new Uint8Array(0);
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}
