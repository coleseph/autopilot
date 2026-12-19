/**
 * The adapter contract suite (AC 6). Every SpeechToText adapter runs the same cases: the fake in
 * CI, and Transcribe when STT_LIVE=1 with credentials (nightly). Returns assertion failures as
 * messages so it needs no test framework of its own.
 */
import { newJobId, type AudioFormat, type SpeechToText, type SttPoll } from './port.js';

export interface ContractTarget {
  readonly adapter: SpeechToText;
  /** An audio object that exists for the adapter (live runs upload a fixture first). */
  readonly object: { readonly bucket: string; readonly key: string };
  readonly format: AudioFormat;
  /** Max polls before giving up (live runs sleep between polls through `wait`). */
  readonly maxPolls?: number;
  readonly wait?: () => Promise<void>;
}

async function finish(t: ContractTarget, jobId: string): Promise<SttPoll> {
  const max = t.maxPolls ?? 20;
  for (let i = 0; i < max; i++) {
    const r = await t.adapter.poll(jobId);
    if (r !== 'running') return r;
    await t.wait?.();
  }
  return 'running';
}

export async function runSttContract(t: ContractTarget): Promise<string[]> {
  const problems: string[] = [];
  const check = (ok: boolean, msg: string) => {
    if (!ok) problems.push(msg);
  };

  const jobId = newJobId();
  await t.adapter.start({ jobId, object: t.object, format: t.format });
  const res = await finish(t, jobId);
  if (res === 'running' || 'failed' in res) {
    problems.push('a started job must finish with words');
  } else {
    check(res.words.length > 0, 'result has words');
    let prev = 0;
    let monotonic = true;
    for (const w of res.words) {
      if (w.startMs < prev || w.endMs < w.startMs) monotonic = false;
      prev = w.startMs;
    }
    check(monotonic, 'word times are monotonic');
    check(
      res.words.every((w) => w.confidence >= 0 && w.confidence <= 1),
      'confidence in 0..1',
    );
  }

  await t.adapter.cleanup(jobId);
  try {
    await t.adapter.cleanup(jobId);
  } catch {
    problems.push('cleanup twice must be fine');
  }

  const unknown = await t.adapter.poll(newJobId());
  check(
    unknown !== 'running' && 'failed' in unknown && unknown.failed === 'unknown_job',
    'an unknown job is a failure, not an exception',
  );

  let refused = false;
  try {
    await t.adapter.start({
      jobId: newJobId(),
      object: { bucket: t.object.bucket, key: 'uploads/not-audio/file' },
      format: t.format,
    });
  } catch {
    refused = true;
  }
  check(refused, 'start refuses a key outside users/<uuid>/audio/');
  return problems;
}
