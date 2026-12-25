import { describe, expect, it } from 'vitest';
import {
  audioType,
  createSession,
  deleteSession,
  loadQueue,
  loadSession,
  loadVoiceStatus,
  setVoiceConsent,
  submitText,
  submitVoice,
} from './index.js';
import { ID, setup } from '../testing/section-setup.js';

describe('Practice through a Call (T-905)', () => {
  const clock = { now: () => 0, sleep: () => Promise.resolve() };
  const audio = {
    bytes: Uint8Array.from([1, 2, 3]),
    contentType: 'audio/webm;codecs=opus',
    durationMs: 4000,
  };

  it('loads the queue, starts, reads, answers in text, and deletes', async () => {
    const { api, call } = setup();
    expect(await loadQueue(call)).toMatchObject({ ok: true });
    expect(await createSession(call, 'common:q1')).toMatchObject({ ok: true });
    expect(await createSession(call, 'common:q1', 'voice')).toMatchObject({ ok: true });
    expect(await loadSession(call, ID)).toMatchObject({ ok: true });
    expect(await submitText(call, ID, 'my answer')).toMatchObject({ ok: true });
    expect(await deleteSession(call, ID)).toEqual({ ok: true, value: true });
    expect(await loadVoiceStatus(call)).toMatchObject({ ok: true });
    expect(await setVoiceConsent(call, true)).toMatchObject({ ok: true });
    expect(api.seen).toContain('PUT /v1/practice/voice/consent');
  });

  it('uploads a spoken answer through the caller put, then answers with the file', async () => {
    const { api, call } = setup();
    const puts: number[] = [];
    const out = await submitVoice(call, ID, audio, {
      put: (_target, bytes) => {
        puts.push(bytes.byteLength);
        return Promise.resolve(true);
      },
      clock,
    });
    expect(out).toMatchObject({ ok: true });
    expect(puts).toEqual([3]);
    expect(api.seen.at(-1)).toBe(`POST /v1/practice/sessions/${ID}/answer`);
  });

  it('never answers when the put fails, and refuses a type or an empty recording', async () => {
    const { api, call } = setup();
    const io = { put: () => Promise.resolve(false), clock };
    expect((await submitVoice(call, ID, audio, io)).ok).toBe(false);
    expect(api.seen.some((k) => k.endsWith('/answer'))).toBe(false);
    const never = { put: () => Promise.reject(new Error('unreachable')), clock };
    expect(await submitVoice(call, ID, { ...audio, contentType: 'text/html' }, never)).toEqual({
      ok: false,
      reason: 'invalid',
    });
    expect(await submitVoice(call, ID, { ...audio, bytes: new Uint8Array() }, never)).toEqual({
      ok: false,
      reason: 'invalid',
    });
    expect(audioType('audio/OGG; codecs=opus')).toBe('audio/ogg');
    expect(audioType('audio/mpeg')).toBeNull();
  });
});
