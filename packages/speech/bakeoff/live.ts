/**
 * Live bake-off (design section 9): `pnpm speech:bakeoff`. Needs AWS credentials and a test
 * bucket, so it never runs in CI or in the sandbox. It synthesizes each fixture with Amazon
 * Polly, uploads the audio under a random test user's `users/<uuid>/audio/<uuid>` key, runs the
 * Transcribe adapter, deletes everything it created, and writes docs/design/T-602-bakeoff.md.
 *
 * Environment: STT_LIVE=1, BAKEOFF_BUCKET (a test bucket with SSE-KMS), BAKEOFF_KMS_KEY (alias or
 * ARN), AWS_REGION and credentials. No real user audio is involved.
 */
import { PollyClient, SynthesizeSpeechCommand } from '@aws-sdk/client-polly';
import { DeleteObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { TranscribeClient } from '@aws-sdk/client-transcribe';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { createTranscribeAdapter } from '../src/transcribe.js';
import type { Fixture } from './fixtures.js';
import { formatReport, runBakeoff } from './run.js';

function need(name: string): string {
  const v = process.env[name];
  if (v === undefined || v === '') throw new Error(`${name} is required for the live bake-off`);
  return v;
}

async function main(): Promise<void> {
  if (process.env['STT_LIVE'] !== '1') throw new Error('Set STT_LIVE=1 to run the live bake-off');
  const bucket = need('BAKEOFF_BUCKET');
  const kmsKeyId = need('BAKEOFF_KMS_KEY');
  const region = process.env['AWS_REGION'] ?? 'us-east-1';
  const polly = new PollyClient({ region });
  const s3 = new S3Client({ region });
  const adapter = createTranscribeAdapter({
    transcribe: new TranscribeClient({ region }),
    s3,
    outputBucket: bucket,
    kmsKeyId,
    // Polly-made audio of a script and a random test user id: no real person's data is sent.
    consent: { isGranted: () => Promise.resolve(true) },
  });
  const testUser = randomUUID();
  const keys: string[] = [];

  const audioFor = async (f: Fixture) => {
    const ssml = `<speak><prosody rate="${f.rate}">${f.script}</prosody></speak>`;
    const res = await polly.send(
      new SynthesizeSpeechCommand({
        Text: ssml,
        TextType: 'ssml',
        VoiceId: f.voice as never,
        OutputFormat: 'mp3',
        Engine: 'neural',
        LanguageCode: 'en-US',
      }),
    );
    const bytes = await res.AudioStream?.transformToByteArray();
    if (bytes === undefined) throw new Error(`no audio for ${f.id}`);
    const key = `users/${testUser}/audio/${randomUUID()}`;
    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: bytes,
        ServerSideEncryption: 'aws:kms',
        SSEKMSKeyId: kmsKeyId,
      }),
    );
    keys.push(key);
    return { bucket, key, format: 'mp3' as const };
  };

  try {
    const report = await runBakeoff({
      adapter,
      audioFor,
      wait: () => new Promise((r) => setTimeout(r, 2_000)),
    });
    const md = formatReport(report);
    await writeFile(new URL('../../../docs/design/T-602-bakeoff.md', import.meta.url), md);
    process.stdout.write(`${md}\n`);
    process.exitCode = report.passed ? 0 : 1;
  } finally {
    for (const Key of keys) await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key }));
  }
}

void main();
