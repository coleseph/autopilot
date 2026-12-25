import { describe, expect, it } from 'vitest';
import type { Call } from '../call.js';
import { run } from '../run.js';
import { ID, setup } from '../testing/section-setup.js';
import type { Transport } from '../transport.js';
import { NOT_MANUAL, loadCopySheet, revealCopyField } from './index.js';

const conflict = (): Call => {
  const transport: Transport = {
    kind: 'bearer',
    preflight: () => null,
    options: () =>
      Promise.resolve({
        baseUrl: 'https://api.test',
        fetch: (() =>
          Promise.resolve(
            new Response(
              JSON.stringify({ error: { code: 'conflict', message: 'x', traceId: 't' } }),
              {
                status: 409,
                headers: { 'content-type': 'application/json' },
              },
            ),
          )) as unknown as typeof fetch,
      }),
    randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => i + 1),
  };
  return (fn) => run(transport, fn);
};

describe('Copy sheet through a Call (T-905)', () => {
  it('loads the sheet, with a hidden answer as a label only, and reveals one value', async () => {
    const { api, call } = setup();
    const sheet = await loadCopySheet(call, ID);
    expect(sheet).toMatchObject({ ok: true, value: { postingUrl: 'https://jobs.example.test/1' } });
    expect(JSON.stringify(sheet)).not.toContain('secret');
    expect(await revealCopyField(call, ID, ID)).toEqual({ ok: true, value: { value: 'secret' } });
    expect(api.seen).toEqual([
      `GET /v1/applications/${ID}/copy-sheet`,
      `GET /v1/applications/${ID}/copy-sheet/${ID}`,
    ]);
  });

  it('answers not_manual for an application that is not in the Manual lane, and fails otherwise', async () => {
    expect(await loadCopySheet(conflict(), ID)).toEqual({ ok: true, value: NOT_MANUAL });
    expect(await revealCopyField(conflict(), ID, ID)).toEqual({ ok: true, value: NOT_MANUAL });
    const failing: Call = () => Promise.resolve({ ok: false, reason: 'unavailable' });
    expect(await loadCopySheet(failing, ID)).toEqual({ ok: false, reason: 'unavailable' });
  });
});
