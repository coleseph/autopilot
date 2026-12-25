import { describe, expect, it } from 'vitest';
import type { Call } from '../call.js';
import { run } from '../run.js';
import type { Transport } from '../transport.js';
import { approveAction, executeAction, loadAgentActions, rejectAction } from './index.js';
import { ID, setup } from '../testing/section-setup.js';

describe('Agents through a Call (T-905)', () => {
  it('lists, approves, rejects and hands off, each by its own route', async () => {
    const { api, call } = setup();
    expect(await loadAgentActions(call)).toEqual({ ok: true, value: [] });
    expect(await approveAction(call, ID)).toEqual({
      ok: true,
      value: { denied: null, value: true },
    });
    expect(await rejectAction(call, ID)).toEqual({
      ok: true,
      value: { denied: null, value: true },
    });
    expect(await executeAction(call, ID)).toEqual({
      ok: true,
      value: { denied: null, value: { channel: 'copy', text: 'hello' } },
    });
    expect(api.seen).toEqual([
      'GET /v1/agents/actions',
      `POST /v1/agents/actions/${ID}/approve`,
      `POST /v1/agents/actions/${ID}/reject`,
      `POST /v1/agents/actions/${ID}/execute`,
    ]);
  });

  it('passes a closed denial through as a value, and a step-up request stays a failure', async () => {
    const refuse = (code: string): Call => {
      const transport: Transport = {
        kind: 'bearer',
        preflight: () => null,
        options: () =>
          Promise.resolve({
            baseUrl: 'https://api.test',
            fetch: ((): Promise<Response> =>
              Promise.resolve(
                new Response(
                  JSON.stringify({
                    error: {
                      code: 'conflict',
                      message: 'x',
                      traceId: 't',
                      details: [{ path: 'action', code }],
                    },
                  }),
                  { status: 409, headers: { 'content-type': 'application/json' } },
                ),
              )) as unknown as typeof fetch,
          }),
        randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => i + 1),
      };
      return (fn) => run(transport, fn);
    };
    expect(await approveAction(refuse('weekly_cap'), ID)).toEqual({
      ok: true,
      value: { denied: 'weekly_cap' },
    });
    expect(await approveAction(refuse('step_up_required'), ID)).toMatchObject({ ok: false });
    expect(await approveAction(refuse('something_else'), ID)).toMatchObject({ ok: false });
  });
});
