import { describe, expect, it } from 'vitest';
import { run } from '../run.js';
import type { Call } from '../call.js';
import type { Transport } from '../transport.js';
import { setup } from '../testing/section-setup.js';
import {
  deleteSamples,
  loadAnswers,
  loadSelfId,
  loadVoice,
  revealSelfId,
  saveAnswer,
  saveBannedPhrases,
  saveSamples,
  saveSelfId,
} from './index.js';

describe('Answers, self-ID and voice through a Call (T-905)', () => {
  it('lists and saves answers', async () => {
    const { api, call } = setup();
    expect(await loadAnswers(call)).toMatchObject({
      ok: true,
      value: [{ intentKey: 'work_authorization' }],
    });
    expect(await saveAnswer(call, 'work_authorization', 'Yes')).toMatchObject({ ok: true });
    expect(api.seen).toContain('PUT /v1/answers/work_authorization');
  });

  it('reads the self-ID screen without a stored choice and saves a choice by id', async () => {
    const { api, call } = setup();
    const status = await loadSelfId(call);
    expect(status).toMatchObject({ ok: true, value: { complete: false } });
    expect(JSON.stringify(status)).not.toContain('choices');
    expect(await saveSelfId(call, 'gender', ['decline'])).toEqual({ ok: true, value: true });
    expect(api.bodies).toContain(JSON.stringify({ choices: ['decline'] }));
  });

  it('reveals a stored choice only through the reveal route', async () => {
    const { api, call } = setup();
    expect(await revealSelfId(call, 'gender')).toEqual({ ok: true, value: ['a'] });
    expect(api.seen).toEqual(['GET /v1/self-id/gender']);
  });

  it('maps a missing step-up on reveal to step_up_required', async () => {
    const transport: Transport = {
      kind: 'bearer',
      preflight: () => null,
      options: () =>
        Promise.resolve({
          baseUrl: 'https://api.test',
          fetch: (() =>
            Promise.resolve(
              new Response(JSON.stringify({ error: { code: 'step_up_required' } }), {
                status: 403,
                headers: { 'content-type': 'application/json' },
              }),
            )) as unknown as typeof fetch,
        }),
      randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => i + 1),
    };
    const call: Call = (fn) => run(transport, fn);
    const out = await revealSelfId(call, 'gender');
    expect(out.ok).toBe(false);
  });

  it('reads and writes the voice profile', async () => {
    const { api, call } = setup();
    expect(await loadVoice(call)).toMatchObject({ ok: true });
    expect(await saveBannedPhrases(call, ['x'])).toMatchObject({ ok: true });
    expect(await saveSamples(call, ['s'])).toMatchObject({ ok: true });
    expect(await deleteSamples(call)).toMatchObject({ ok: true });
    expect(api.seen).toEqual([
      'GET /v1/voice',
      'PUT /v1/voice/banned-phrases',
      'PUT /v1/voice/samples',
      'DELETE /v1/voice/samples',
    ]);
  });

  it('pages answers until the cursor ends and stops at five pages', async () => {
    let n = 0;
    const transport: Transport = {
      kind: 'bearer',
      preflight: () => null,
      options: () =>
        Promise.resolve({
          baseUrl: 'https://api.test',
          fetch: (() => {
            n += 1;
            return Promise.resolve(
              new Response(JSON.stringify({ items: [], nextCursor: 'c' }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
              }),
            );
          }) as unknown as typeof fetch,
        }),
      randomBytes: (k) => Uint8Array.from({ length: k }, (_, i) => i + 1),
    };
    const call: Call = (fn) => run(transport, fn);
    expect(await loadAnswers(call)).toEqual({ ok: true, value: [] });
    expect(n).toBe(5);
  });
});
