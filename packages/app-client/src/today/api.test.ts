import { describe, expect, it } from 'vitest';
import { MAX_PAGES, loadTodayApplications } from './index.js';
import { run } from '../run.js';
import type { Call } from '../call.js';
import type { Transport } from '../transport.js';

const item = (n: number) => ({
  id: `018f0000-0000-7000-8000-${String(n).padStart(12, '0')}`,
  title: `Role ${String(n)}`,
  company: 'Acme',
  profile: 'Backend',
  state: 'awaiting_review',
  lane: 'one_tap',
  updatedAt: '2026-12-18T00:00:00.000Z',
  strength: 80,
  ready: false,
});

/** A server with `pages` pages of one application each, or one that fails on `failAt`. */
function server(pages: number, failAt = -1) {
  const queries: string[] = [];
  const fetchImpl = (input: string | URL): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input.href);
    queries.push(url.search);
    const page = Number(/cursor=(\d+)/u.exec(url.search)?.[1] ?? '0');
    if (page === failAt)
      return Promise.resolve(
        new Response(JSON.stringify({ error: { code: 'internal', message: 'm', traceId: 't' } }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        }),
      );
    const body = {
      items: [item(page)],
      nextCursor: page + 1 < pages ? String(page + 1) : null,
      total: pages,
    };
    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
  };
  const transport: Transport = {
    kind: 'bearer',
    preflight: () => null,
    options: () =>
      Promise.resolve({ baseUrl: 'https://api.test', fetch: fetchImpl as typeof fetch }),
    randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => i + 1),
  };
  const call: Call = (fn) => run(transport, fn);
  return { call, queries };
}

describe('the application list Today reads (T-905)', () => {
  it('follows the cursor to the last page and keeps only the fields Today uses', async () => {
    const { call, queries } = server(3);
    const res = await loadTodayApplications(call);
    expect(res.ok && res.value.map((a) => a.title)).toEqual(['Role 0', 'Role 1', 'Role 2']);
    expect(res.ok && Object.keys(res.value[0] ?? {}).sort()).toEqual(
      ['company', 'id', 'state', 'strength', 'title', 'updatedAt'].sort(),
    );
    expect(queries).toEqual(['', '?cursor=1', '?cursor=2']);
  });

  it('stops after MAX_PAGES pages like the web board', async () => {
    const { call, queries } = server(MAX_PAGES + 5);
    const res = await loadTodayApplications(call);
    expect(res.ok && res.value).toHaveLength(MAX_PAGES);
    expect(queries).toHaveLength(MAX_PAGES);
  });

  it('returns the reason and no partial list when a page fails', async () => {
    const { call } = server(3, 1);
    expect(await loadTodayApplications(call)).toEqual({ ok: false, reason: 'unavailable' });
  });
});
