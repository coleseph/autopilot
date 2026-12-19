import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { runSttContract } from './contract.js';
import { FakeSpeechToText } from './fake.js';
import { evaluateOptOutPolicy, verifyAiOptOut } from './opt-out.js';
import { jobUuid, newJobId, outputKeyFor } from './port.js';
import { createTranscribeAdapter, parseTranscribeOutput } from './transcribe.js';

const KEY = `users/${randomUUID()}/audio/${randomUUID()}`;
const object = { bucket: 'clean-bucket', key: KEY };

const TRANSCRIBE_JSON = {
  results: {
    transcripts: [{ transcript: 'I fixed it.' }],
    items: [
      {
        type: 'pronunciation',
        start_time: '0.1',
        end_time: '0.4',
        alternatives: [{ content: 'I', confidence: '0.99' }],
      },
      {
        type: 'pronunciation',
        start_time: '0.5',
        end_time: '0.9',
        alternatives: [{ content: 'fixed', confidence: '0.97' }],
      },
      {
        type: 'pronunciation',
        start_time: '1.0',
        end_time: '1.2',
        alternatives: [{ content: 'it', confidence: '0.9' }],
      },
      { type: 'punctuation', alternatives: [{ content: '.', confidence: '0.0' }] },
    ],
  },
};

type Cmd = { constructor: { name: string }; input: Record<string, unknown> };

/** A stand-in for Transcribe plus S3 that records commands and keeps job state. */
function stubs() {
  const sent: Cmd[] = [];
  const jobs = new Map<string, { polls: number; key: string }>();
  const objects = new Set<string>();
  const transcribe = {
    send: (cmd: Cmd) => {
      sent.push(cmd);
      const name = cmd.constructor.name;
      const job = String(cmd.input['TranscriptionJobName']);
      if (name === 'StartTranscriptionJobCommand') {
        jobs.set(job, { polls: 0, key: String(cmd.input['OutputKey']) });
        objects.add(String(cmd.input['OutputKey']));
        return Promise.resolve({});
      }
      if (name === 'GetTranscriptionJobCommand') {
        const j = jobs.get(job);
        if (!j)
          return Promise.reject(Object.assign(new Error('x'), { name: 'BadRequestException' }));
        j.polls += 1;
        return Promise.resolve({
          TranscriptionJob: { TranscriptionJobStatus: j.polls < 2 ? 'IN_PROGRESS' : 'COMPLETED' },
        });
      }
      jobs.delete(job); // DeleteTranscriptionJob
      return Promise.resolve({});
    },
  };
  const s3 = {
    send: (cmd: Cmd) => {
      sent.push(cmd);
      const key = String(cmd.input['Key']);
      if (cmd.constructor.name === 'DeleteObjectCommand') {
        objects.delete(key);
        return Promise.resolve({});
      }
      return Promise.resolve({
        Body: { transformToString: () => Promise.resolve(JSON.stringify(TRANSCRIBE_JSON)) },
      });
    },
  };
  return { sent, objects, transcribe, s3 } as const;
}

describe('SpeechToText contract (AC 6)', () => {
  it('the fake passes', async () => {
    expect(
      await runSttContract({ adapter: new FakeSpeechToText(), object, format: 'webm' }),
    ).toEqual([]);
  });

  it('the Transcribe adapter passes against stubbed clients', async () => {
    const s = stubs();
    const adapter = createTranscribeAdapter({
      transcribe: s.transcribe as never,
      s3: s.s3 as never,
      outputBucket: 'clean-bucket',
      kmsKeyId: 'alias/clean',
    });
    expect(await runSttContract({ adapter, object, format: 'webm' })).toEqual([]);
    expect(s.objects.size).toBe(0); // output deleted by cleanup
  });
});

describe('Transcribe adapter', () => {
  it('names jobs and outputs without user or session ids', async () => {
    const s = stubs();
    const adapter = createTranscribeAdapter({
      transcribe: s.transcribe as never,
      s3: s.s3 as never,
      outputBucket: 'clean-bucket',
      kmsKeyId: 'alias/clean',
    });
    const jobId = newJobId();
    await adapter.start({ jobId, object, format: 'webm' });
    const start = s.sent[0]?.input ?? {};
    const userId = KEY.split('/')[1] ?? '';
    expect(JSON.stringify({ ...start, Media: undefined })).not.toContain(userId);
    expect(start['TranscriptionJobName']).toBe(jobId);
    expect(start['OutputKey']).toBe(outputKeyFor(jobUuid(jobId) ?? ''));
    expect(start['LanguageCode']).toBe('en-US');
    expect(start['OutputEncryptionKMSKeyId']).toBe('alias/clean');
    expect(start['Settings']).toEqual({ ShowSpeakerLabels: false });
  });

  it('refuses job ids that are not ours', async () => {
    const adapter = createTranscribeAdapter({
      transcribe: stubs().transcribe as never,
      s3: stubs().s3 as never,
      outputBucket: 'b',
      kmsKeyId: 'alias/clean',
    });
    await expect(adapter.start({ jobId: 'user-123', object, format: 'webm' })).rejects.toThrow();
    expect(await adapter.poll('user-123')).toEqual({ failed: 'unknown_job' });
  });

  it('parses output into words with punctuation', () => {
    const out = parseTranscribeOutput(TRANSCRIBE_JSON);
    expect(out?.words.map((w) => w.kind)).toEqual(['word', 'word', 'word', 'punct']);
    expect(out?.words[1]).toMatchObject({ text: 'fixed', startMs: 500, endMs: 900 });
    expect(parseTranscribeOutput({ nope: 1 })).toBeNull();
  });
});

describe('verifyAiOptOut (AC 5)', () => {
  const policy = (services: unknown) => JSON.stringify({ services });
  const optOut = { opt_out_policy: { '@@assign': 'optOut' } };
  const optIn = { opt_out_policy: { '@@assign': 'optIn' } };

  it('is ok only when transcribe, or default, opts out', () => {
    expect(evaluateOptOutPolicy(policy({ default: optOut }))).toEqual({ ok: true });
    expect(evaluateOptOutPolicy(policy({ transcribe: optOut }))).toEqual({ ok: true });
    expect(evaluateOptOutPolicy(policy({ default: optOut, transcribe: optIn }))).toEqual({
      ok: false,
      reason: 'opted_in',
    });
    expect(evaluateOptOutPolicy(policy({ rekognition: optOut }))).toMatchObject({ ok: false });
    expect(evaluateOptOutPolicy('not json')).toMatchObject({ ok: false });
    expect(evaluateOptOutPolicy(undefined)).toMatchObject({ ok: false });
  });

  it('a failed API call is a failed check', async () => {
    const down = { send: () => Promise.reject(new Error('denied')) };
    expect(await verifyAiOptOut(down as never)).toEqual({ ok: false, reason: 'check_failed' });
    const up = {
      send: () =>
        Promise.resolve({ EffectivePolicy: { PolicyContent: policy({ default: optOut }) } }),
    };
    expect(await verifyAiOptOut(up as never)).toEqual({ ok: true });
  });
});
