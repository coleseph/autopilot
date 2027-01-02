import { describe, expect, it } from 'vitest';
import { run } from '../run.js';
import type { Call } from '../call.js';
import type { Transport } from '../transport.js';
import {
  loadBlockSuggestions,
  loadVisibility,
  renewVisibility,
  saveVisibility,
  stopVisibility,
} from './index.js';
import { setup } from '../testing/section-setup.js';

const FACTS = {
  skills: true,
  region: false,
  workModes: false,
  relocationOk: false,
  activeThisMonth: false,
};

describe('Visibility through a Call (T-975)', () => {
  it('reads the state and the suggestions, saves with the acknowledged warning, renews and stops', async () => {
    const { api, call } = setup();
    expect(await loadVisibility(call)).toMatchObject({ ok: true, value: { status: 'active' } });
    expect(await loadBlockSuggestions(call)).toMatchObject({
      ok: true,
      value: { unmatched: ['TinyCo'] },
    });
    const blocks = [
      { companyId: '018f0000-0000-7000-8000-0000000000a2', source: 'current_job' as const },
    ];
    const seen = { status: 'active' as const, blockedCompanyIds: [] };
    expect(await saveVisibility(call, { chosenFacts: FACTS, blocks, seen })).toMatchObject({
      ok: true,
      value: { changed: false },
    });
    expect(await renewVisibility(call)).toMatchObject({ ok: true });
    expect(await stopVisibility(call)).toMatchObject({ ok: true });
    expect(api.seen).toEqual([
      'GET /v1/visibility',
      'GET /v1/visibility/block-suggestions',
      'PUT /v1/visibility',
      'POST /v1/visibility/renew',
      'POST /v1/visibility/withdraw',
    ]);
    expect(JSON.parse(api.bodies[0] ?? '{}')).toEqual({
      chosenFacts: FACTS,
      blocks,
      warningAcknowledged: true,
      seen,
    });
  });

  it('T-975: a save refused because it changed elsewhere says so; any other conflict is a failure', async () => {
    const answer = (details: { path: string; code: string }[]): Call => {
      const transport: Transport = {
        kind: 'bearer',
        preflight: () => null,
        options: () =>
          Promise.resolve({
            baseUrl: 'https://api.test',
            fetch: (() =>
              Promise.resolve(
                new Response(
                  JSON.stringify({
                    error: { code: 'conflict', message: 'x', traceId: 't', details },
                  }),
                  { status: 409, headers: { 'content-type': 'application/json' } },
                ),
              )) as unknown as typeof fetch,
          }),
        randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => i + 1),
      };
      return (fn) => run(transport, fn);
    };
    const input = {
      chosenFacts: FACTS,
      blocks: [],
      seen: { status: 'off' as const, blockedCompanyIds: [] },
    };
    expect(
      await saveVisibility(answer([{ path: 'seen', code: 'changed_elsewhere' }]), input),
    ).toEqual({ ok: true, value: { changed: true } });
    expect(await saveVisibility(answer([]), input)).toEqual({ ok: false, reason: 'limit_reached' });
  });
});
