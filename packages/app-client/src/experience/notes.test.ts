import { describe, expect, it } from 'vitest';
import {
  answerNote,
  confirmNote,
  deleteNote,
  loadCurrentNote,
  loadFirstResume,
  loadFirstResumeFile,
  startNote,
} from './index.js';
import { run } from '../run.js';
import type { Transport } from '../transport.js';
import { ID, setup } from '../testing/section-setup.js';

describe('start without a resume through a Call (T-741)', () => {
  it('starts, reads, answers, confirms and deletes the note', async () => {
    const { api, call } = setup();
    expect(await startNote(call, { label: 'club', text: 'I ran it.' })).toMatchObject({
      ok: true,
      value: { status: 'reading' },
    });
    expect(await loadCurrentNote(call)).toMatchObject({ ok: true, value: { id: ID } });
    expect(await answerNote(call, ID, { text: 'I wrote the sheet.' })).toMatchObject({ ok: true });
    expect(await answerNote(call, ID, { skip: true })).toMatchObject({ ok: true });
    expect(
      await confirmNote(call, ID, {
        round: 1,
        kind: 'volunteer',
        title: 'Food drive',
        organisation: null,
        start: null,
        end: null,
        isCurrent: false,
        facts: [{ ref: 0, text: 'I ran the food drive for my club.' }],
      }),
    ).toMatchObject({ ok: true });
    expect(await deleteNote(call, ID)).toMatchObject({ ok: true });
    expect(api.seen).toEqual([
      'POST /v1/experience/notes',
      'GET /v1/experience/notes/current',
      `POST /v1/experience/notes/${ID}/answer`,
      `POST /v1/experience/notes/${ID}/answer`,
      `POST /v1/experience/notes/${ID}/confirm`,
      `DELETE /v1/experience/notes/${ID}`,
    ]);
    expect(JSON.parse(api.bodies[1] ?? '{}')).toEqual({ round: 1, text: 'I wrote the sheet.' });
    expect(JSON.parse(api.bodies[2] ?? '{}')).toEqual({ round: 1, skip: true });
  });

  it('loads the first resume and its file', async () => {
    const { api, call } = setup();
    expect(await loadFirstResume(call)).toMatchObject({ ok: true, value: { leftOut: [] } });
    expect(await loadFirstResumeFile(call, 'pdf')).toMatchObject({
      ok: true,
      value: { filename: 'resume.pdf' },
    });
    expect(api.seen).toEqual(['GET /v1/experience/resume', 'GET /v1/experience/resume/file']);
  });

  it("returns the API's first detail code with a refusal and nothing else", async () => {
    const transport: Transport = {
      kind: 'bearer',
      preflight: () => null,
      options: () =>
        Promise.resolve({
          baseUrl: 'https://api.test',
          // A test double of the network: the one place a refusal with details is needed.
          fetch: (() =>
            Promise.resolve(
              new Response(
                JSON.stringify({
                  error: {
                    code: 'conflict',
                    message: 'secret words',
                    traceId: 't',
                    details: [{ path: '', code: 'ai_consent_required' }],
                  },
                }),
                { status: 409, headers: { 'content-type': 'application/json' } },
              ),
            )) as unknown as typeof fetch,
        }),
      randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => i + 1),
    };
    const out = await startNote((fn) => run(transport, fn), { label: 'club', text: 'x' });
    expect(JSON.stringify(out)).not.toContain('secret');
    expect(out).toEqual({ ok: false, reason: 'limit_reached', code: 'ai_consent_required' });
  });
});
