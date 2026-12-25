/**
 * The only module that imports the Transcribe SDK (Semgrep rule autopilot.stt-sdk-boundary).
 * Batch jobs read an object in our clean bucket and write their JSON to `stt/<uuid>.json` in that
 * bucket, encrypted with our key; `cleanup` deletes the provider job and that output object.
 */
import { DeleteObjectCommand, GetObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import {
  DeleteTranscriptionJobCommand,
  GetTranscriptionJobCommand,
  StartTranscriptionJobCommand,
  TranscribeClient,
} from '@aws-sdk/client-transcribe';
import * as z from 'zod/v4';
import {
  assertStartable,
  jobUuid,
  outputKeyFor,
  requireSttConsent,
  type SpeechToText,
  type SttConsentPort,
  type SttPoll,
  type SttStart,
  type SttWord,
} from './port.js';

export interface TranscribeAdapterOptions {
  readonly transcribe: Pick<TranscribeClient, 'send'>;
  readonly s3: Pick<S3Client, 'send'>;
  /** The clean bucket: the job output goes here under `stt/`. */
  readonly outputBucket: string;
  /** Required: the transcript output is never written under SSE-S3. */
  readonly kmsKeyId: string;
  /** Required (T-924): `start` is refused unless the audio's owner granted AI use. */
  readonly consent: SttConsentPort;
}

const Item = z.object({
  type: z.enum(['pronunciation', 'punctuation']),
  start_time: z.string().optional(),
  end_time: z.string().optional(),
  alternatives: z.array(z.object({ content: z.string(), confidence: z.string().optional() })),
});
const Output = z.object({
  results: z.object({
    transcripts: z.array(z.object({ transcript: z.string() })),
    items: z.array(Item),
  }),
});

/** Maps Transcribe's output JSON to words; punctuation inherits the previous word's end time. */
export function parseTranscribeOutput(raw: unknown): { words: SttWord[]; text: string } | null {
  const parsed = Output.safeParse(raw);
  if (!parsed.success) return null;
  const words: SttWord[] = [];
  let lastEnd = 0;
  for (const item of parsed.data.results.items) {
    const alt = item.alternatives[0];
    if (alt === undefined) continue;
    if (item.type === 'pronunciation') {
      const startMs = Math.round(Number(item.start_time ?? '0') * 1000);
      const endMs = Math.round(Number(item.end_time ?? '0') * 1000);
      lastEnd = endMs;
      words.push({
        text: alt.content,
        startMs,
        endMs,
        confidence: Number(alt.confidence ?? '0'),
        kind: 'word',
      });
    } else {
      words.push({
        text: alt.content,
        startMs: lastEnd,
        endMs: lastEnd,
        confidence: 1,
        kind: 'punct',
      });
    }
  }
  return { words, text: parsed.data.results.transcripts[0]?.transcript ?? '' };
}

const isNamed = (err: unknown, ...names: string[]): boolean =>
  err instanceof Error && names.includes(err.name);

/** One poll of a Transcribe job: still running, failed, or its parsed transcript from S3. */
async function pollJob(
  opts: TranscribeAdapterOptions,
  jobId: string,
  key: string,
): Promise<SttPoll> {
  let status: string | undefined;
  try {
    const res = await opts.transcribe.send(
      new GetTranscriptionJobCommand({ TranscriptionJobName: jobId }),
    );
    status = res.TranscriptionJob?.TranscriptionJobStatus;
  } catch (err) {
    if (isNamed(err, 'BadRequestException', 'NotFoundException')) {
      return { failed: 'unknown_job' };
    }
    throw err;
  }
  if (status === 'QUEUED' || status === 'IN_PROGRESS') return 'running';
  if (status !== 'COMPLETED') return { failed: 'provider_failed' };
  const obj = await opts.s3.send(new GetObjectCommand({ Bucket: opts.outputBucket, Key: key }));
  const body = await obj.Body?.transformToString();
  let json: unknown;
  try {
    json = body === undefined ? null : JSON.parse(body);
  } catch {
    json = null;
  }
  const out = parseTranscribeOutput(json);
  return out ?? { failed: 'bad_audio' };
}

export function createTranscribeAdapter(opts: TranscribeAdapterOptions): SpeechToText {
  const outputKey = (jobId: string): string | null => {
    const uuid = jobUuid(jobId);
    return uuid === null ? null : outputKeyFor(uuid);
  };

  return {
    provider: 'aws-transcribe',

    async start(job: SttStart): Promise<void> {
      const uuid = assertStartable(job);
      await requireSttConsent(opts.consent, job.object.key);
      await opts.transcribe.send(
        new StartTranscriptionJobCommand({
          TranscriptionJobName: job.jobId,
          LanguageCode: 'en-US',
          MediaFormat: job.format,
          Media: { MediaFileUri: `s3://${job.object.bucket}/${job.object.key}` },
          OutputBucketName: opts.outputBucket,
          OutputKey: outputKeyFor(uuid),
          OutputEncryptionKMSKeyId: opts.kmsKeyId,
          Settings: { ShowSpeakerLabels: false },
        }),
      );
    },

    async poll(jobId: string): Promise<SttPoll> {
      const key = outputKey(jobId);
      if (key === null) return { failed: 'unknown_job' };
      return pollJob(opts, jobId, key);
    },

    async cleanup(jobId: string): Promise<void> {
      const key = outputKey(jobId);
      if (key === null) return;
      try {
        await opts.transcribe.send(
          new DeleteTranscriptionJobCommand({ TranscriptionJobName: jobId }),
        );
      } catch (err) {
        if (!isNamed(err, 'BadRequestException', 'NotFoundException')) throw err;
      }
      // S3 DeleteObject succeeds on a missing key, so a retry is safe.
      await opts.s3.send(new DeleteObjectCommand({ Bucket: opts.outputBucket, Key: key }));
    },
  };
}

/**
 * The production adapter with its own Transcribe client (T-701): callers outside this package never
 * construct a speech SDK client (Semgrep autopilot.stt-sdk-boundary).
 */
export function createAwsTranscribeAdapter(
  opts: Omit<TranscribeAdapterOptions, 'transcribe'> & { readonly region?: string },
): SpeechToText {
  const { region, ...rest } = opts;
  return createTranscribeAdapter({
    ...rest,
    transcribe: new TranscribeClient(region === undefined ? {} : { region }),
  });
}
