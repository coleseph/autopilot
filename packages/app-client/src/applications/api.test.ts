import { describe, expect, it } from 'vitest';
import type { Call } from '../call.js';
import { run } from '../run.js';
import type { Transport } from '../transport.js';
import { ID, setup } from '../testing/section-setup.js';
import { loadApplication, loadApplications, loadReady } from './index.js';

describe('Applications through a Call (T-905)', () => {
  it('loads the board, the ready list and one application', async () => {
    const { api, call } = setup();
    expect(await loadApplications(call)).toMatchObject({
      ok: true,
      value: [{ id: ID, state: 'submitted', strength: 80, timeline: [], emails: [] }],
    });
    expect(await loadReady(call)).toEqual({
      ok: true,
      value: [
        { id: ID, title: 'Engineer', company: 'Acme', approvedAt: '2026-12-19T09:00:00.000Z' },
      ],
    });
    const one = await loadApplication(call, ID);
    expect(one).toMatchObject({
      ok: true,
      value: {
        strengthParts: [{ label: 'Pay fit', score: 70 }],
        timeline: [{ label: 'Started as queued', actor: 'system' }],
        emails: [{ kindLabel: 'Rejection', receivedAt: '' }],
      },
    });
    expect(api.seen).toEqual([
      'GET /v1/applications',
      'GET /v1/applications/ready',
      `GET /v1/applications/${ID}`,
    ]);
  });

  it('follows the cursor across pages, stopping at the page limit, and reports a failure', async () => {
    const item = {
      id: ID,
      title: 'T',
      company: 'C',
      profile: 'P',
      state: 'queued',
      lane: null,
      updatedAt: '2026-12-19T10:00:00.000Z',
      strength: null,
      ready: false,
    };
    const seen: string[] = [];
    const callWith = (reply: (url: URL) => Response): Call => {
      const transport: Transport = {
        kind: 'bearer',
        preflight: () => null,
        options: () =>
          Promise.resolve({
            baseUrl: 'https://api.test',
            fetch: ((input: string | URL) => {
              const url = new URL(typeof input === 'string' ? input : input.href);
              seen.push(`${url.pathname}${url.search}`);
              return Promise.resolve(reply(url));
            }) as unknown as typeof fetch,
          }),
        randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => i + 1),
      };
      return (fn) => run(transport, fn);
    };
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    const twoPages = callWith((url) =>
      json({ items: [item], nextCursor: url.search.includes('cursor') ? null : 'c2' }),
    );
    expect(await loadApplications(twoPages)).toMatchObject({ ok: true, value: [{}, {}] });
    expect(seen).toEqual(['/v1/applications', '/v1/applications?cursor=c2']);
    seen.length = 0;
    const endless = callWith(() => json({ items: [item], nextCursor: 'more' }));
    const all = await loadApplications(endless);
    expect(all.ok && all.value.length).toBe(10);
    expect(seen).toHaveLength(10);
    const down = callWith(() =>
      json({ error: { code: 'not_found', message: 'x', traceId: 't' } }, 404),
    );
    expect(await loadApplication(down, ID)).toEqual({ ok: false, reason: 'not_found' });
  });
});
