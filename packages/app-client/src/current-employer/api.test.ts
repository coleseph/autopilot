import { describe, expect, it } from 'vitest';
import { loadCurrentEmployer, saveCurrentEmployer } from './index.js';
import { run } from '../run.js';
import type { Call } from '../call.js';

const view = { answered: true, none: false, employers: [{ name: 'Acme', answer: 'never' }] };
const body = {
  none: false,
  employers: [{ name: 'Acme', answer: 'usual' as const }],
  client: 'ios' as const,
};

/** One call that answers every request with `status` and `payload`, and remembers what was asked. */
function rig(status: number, payload: unknown) {
  const seen: string[] = [];
  const fetchFn = (input: string | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input.href);
    seen.push(`${init?.method ?? 'GET'} ${url.pathname}`);
    return Promise.resolve(
      new Response(JSON.stringify(payload), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    );
  };
  const call: Call = (fn) =>
    run(
      {
        kind: 'bearer',
        preflight: () => null,
        options: () => Promise.resolve({ baseUrl: 'https://api.test', fetch: fetchFn as never }),
        randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => i + 1),
      },
      fn,
    );
  return { call, seen };
}

describe('current employer through a Call (T-998)', () => {
  it('reads the answers, and saves with the plain or the step-up route', async () => {
    const r = rig(200, view);
    expect(await loadCurrentEmployer(r.call)).toMatchObject({
      ok: true,
      value: { answered: true },
    });
    expect(await saveCurrentEmployer(r.call, body, false)).toMatchObject({ ok: true });
    expect(await saveCurrentEmployer(r.call, body, true)).toMatchObject({ ok: true });
    expect(r.seen).toEqual([
      'GET /v1/current-employer',
      'PATCH /v1/current-employer',
      'PUT /v1/current-employer',
    ]);
  });

  it('a 409 on the plain save asks for the step-up check; another failure stays a failure', async () => {
    const conflict = rig(409, { error: { code: 'conflict', message: 'x', traceId: 't' } });
    expect(await saveCurrentEmployer(conflict.call, body, false)).toEqual({
      ok: true,
      value: 'needs_step_up',
    });
    const down = rig(503, { error: { code: 'unavailable', message: 'x', traceId: 't' } });
    expect(await saveCurrentEmployer(down.call, body, false)).toMatchObject({ ok: false });
  });
});
