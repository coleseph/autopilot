/** Replays scripted transcripts (design section 4). Records calls so tests can assert cleanup. */
import {
  assertStartable,
  requireSttConsent,
  type SttConsentPort,
  type SpeechToText,
  type SttFailure,
  type SttPoll,
  type SttStart,
  type SttWord,
} from './port.js';

export interface FakeTranscript {
  readonly words: readonly SttWord[];
  readonly text: string;
}

export interface FakeSttOptions {
  /** Polls that answer `running` before the result, per job. Default 1. */
  readonly runningPolls?: number;
  /** What a job returns; defaults to a short fluent answer. */
  readonly transcript?: (job: SttStart) => FakeTranscript | SttFailure;
  /** When set, `start` enforces consent exactly as the real adapter does. */
  readonly consent?: SttConsentPort;
}

const word = (text: string, startMs: number): SttWord => ({
  text,
  startMs,
  endMs: startMs + 300,
  confidence: 0.99,
  kind: 'word',
});

export const DEFAULT_FAKE_TRANSCRIPT: FakeTranscript = {
  words: ['I', 'fixed', 'the', 'slow', 'checkout', 'page'].map((w, i) => word(w, i * 400)),
  text: 'I fixed the slow checkout page',
};

export class FakeSpeechToText implements SpeechToText {
  readonly provider = 'fake' as const;
  readonly started: SttStart[] = [];
  readonly cleaned: string[] = [];
  private readonly jobs = new Map<string, { job: SttStart; polls: number }>();

  constructor(private readonly opts: FakeSttOptions = {}) {}

  async start(job: SttStart): Promise<void> {
    assertStartable(job);
    if (this.opts.consent !== undefined) await requireSttConsent(this.opts.consent, job.object.key);
    this.started.push(job);
    this.jobs.set(job.jobId, { job, polls: 0 });
  }

  poll(jobId: string): Promise<SttPoll> {
    const entry = this.jobs.get(jobId);
    if (entry === undefined) return Promise.resolve({ failed: 'unknown_job' });
    entry.polls += 1;
    if (entry.polls <= (this.opts.runningPolls ?? 1)) return Promise.resolve('running');
    const out = this.opts.transcript?.(entry.job) ?? DEFAULT_FAKE_TRANSCRIPT;
    return Promise.resolve(typeof out === 'string' ? { failed: out } : out);
  }

  cleanup(jobId: string): Promise<void> {
    this.cleaned.push(jobId);
    this.jobs.delete(jobId);
    return Promise.resolve();
  }
}
