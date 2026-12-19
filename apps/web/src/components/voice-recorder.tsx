'use client';

import { Button } from '@autopilot/ui';
import { useEffect, useRef, useState } from 'react';
import {
  MAX_ANSWER_SECONDS,
  MIC_TEXT,
  MIN_ANSWER_SECONDS,
  RETENTION_NOTE,
  formatClock,
  micProblem,
  pickMimeType,
  type MicProblem,
  type RecorderStatus,
} from '../lib/voice-recorder.js';

interface Props {
  readonly sessionId: string;
}

/**
 * Records one spoken answer. The microphone is asked for only when the person presses "Start
 * recording" (this component renders only after they gave voice consent). They can replay it
 * before sending, record again, or leave and type instead (the page keeps that option visible).
 * The timer is announced when recording starts and stops, not every second.
 */
export function VoiceRecorder({ sessionId }: Props) {
  const [status, setStatus] = useState<RecorderStatus>('idle');
  const [elapsed, setElapsed] = useState(0);
  const [problem, setProblem] = useState<MicProblem | 'send_failed' | null>(null);
  const [replayUrl, setReplayUrl] = useState<string | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const blob = useRef<Blob | null>(null);
  const startedAt = useRef(0);
  const duration = useRef(0);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const supported =
    typeof window !== 'undefined' &&
    typeof MediaRecorder !== 'undefined' &&
    typeof navigator.mediaDevices.getUserMedia === 'function';

  useEffect(
    () => () => {
      if (timer.current) clearInterval(timer.current);
      recorder.current?.stream.getTracks().forEach((t) => {
        t.stop();
      });
    },
    [],
  );
  useEffect(
    () => () => {
      if (replayUrl) URL.revokeObjectURL(replayUrl);
    },
    [replayUrl],
  );

  async function start(): Promise<void> {
    setProblem(null);
    const type = pickMimeType((t) => MediaRecorder.isTypeSupported(t));
    if (type === null) {
      setProblem('unsupported');
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      setProblem(micProblem(err));
      return;
    }
    const rec = new MediaRecorder(stream, { mimeType: type });
    chunks.current = [];
    rec.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.current.push(e.data);
    };
    rec.onstop = () => {
      stream.getTracks().forEach((t) => {
        t.stop();
      });
      if (timer.current) clearInterval(timer.current);
      duration.current = Math.min(MAX_ANSWER_SECONDS * 1000, Date.now() - startedAt.current);
      blob.current = new Blob(chunks.current, { type: rec.mimeType || type });
      setReplayUrl(URL.createObjectURL(blob.current));
      setStatus('recorded');
    };
    recorder.current = rec;
    startedAt.current = Date.now();
    setElapsed(0);
    rec.start();
    setStatus('recording');
    timer.current = setInterval(() => {
      const ms = Date.now() - startedAt.current;
      setElapsed(ms);
      if (ms >= MAX_ANSWER_SECONDS * 1000 && rec.state === 'recording') rec.stop();
    }, 250);
  }

  function stop(): void {
    if (recorder.current?.state === 'recording') recorder.current.stop();
  }

  function again(): void {
    blob.current = null;
    setReplayUrl(null);
    setElapsed(0);
    setStatus('idle');
  }

  async function send(): Promise<void> {
    const audio = blob.current;
    if (!audio) return;
    setStatus('sending');
    setProblem(null);
    try {
      const res = await fetch(
        `/interviews/practice/${sessionId}/voice?durationMs=${String(Math.max(1, Math.round(duration.current)))}`,
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': audio.type },
          body: audio,
        },
      );
      if (res.ok) {
        window.location.assign(`/interviews/practice/${sessionId}`);
        return;
      }
      const body = (await res.json().catch(() => ({}))) as { reason?: string };
      window.location.assign(
        `/interviews/practice/${sessionId}?error=${encodeURIComponent(body.reason ?? 'unavailable')}`,
      );
    } catch {
      setProblem('send_failed');
      setStatus('recorded');
    }
  }

  if (!supported) return <p role="alert">{MIC_TEXT.unsupported}</p>;
  const tooShort = duration.current < MIN_ANSWER_SECONDS * 1000;
  return (
    <section aria-labelledby="rec-h">
      <h2 id="rec-h">Record your answer</h2>
      <p id="rec-help">
        You have up to {MAX_ANSWER_SECONDS / 60} minutes. {RETENTION_NOTE}
      </p>
      {problem !== null ? (
        <p role="alert">
          {problem === 'send_failed'
            ? 'We could not send the recording. Check your connection and try again.'
            : MIC_TEXT[problem]}
        </p>
      ) : null}
      {status === 'idle' ? (
        <Button type="button" onClick={() => void start()} aria-describedby="rec-help">
          Start recording
        </Button>
      ) : null}
      {status === 'recording' ? (
        <>
          <p role="status">Recording. Press stop when you have finished.</p>
          <p aria-hidden="true">
            {formatClock(elapsed)} of {formatClock(MAX_ANSWER_SECONDS * 1000)}
          </p>
          <Button type="button" onClick={stop}>
            Stop recording
          </Button>
        </>
      ) : null}
      {status === 'recorded' || status === 'sending' ? (
        <>
          <p role="status">
            Recorded {formatClock(duration.current)}.{' '}
            {tooShort ? 'That is quite short; a fuller answer scores better.' : ''}
          </p>
          {replayUrl ? <audio controls src={replayUrl} aria-label="Your recording" /> : null}
          <p>
            <Button type="button" onClick={() => void send()} disabled={status === 'sending'}>
              {status === 'sending' ? 'Sending…' : 'Get feedback'}
            </Button>{' '}
            <Button
              type="button"
              variant="secondary"
              onClick={again}
              disabled={status === 'sending'}
            >
              Record again
            </Button>
          </p>
        </>
      ) : null}
    </section>
  );
}
