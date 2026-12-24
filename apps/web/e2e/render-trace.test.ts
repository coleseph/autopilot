/**
 * T-805 AC 4: every API call a page render makes carries a `traceparent`, all calls of one render
 * share its trace id, two renders get different ids, and a visitor cannot choose the id. The fake
 * API records what the real production build sends.
 */
import { type ChildProcess } from 'node:child_process';
import { createServer as createHttpServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freePort, startServer, waitFor } from './support/harness.js';

const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-01$/;

describe('render trace to the API (T-805)', () => {
  const ID = '0190f000-0000-7000-8000-00000000000a';
  let api: Server;
  let web: ChildProcess;
  let webBase = '';
  const calls: { path: string; traceparent: string | undefined }[] = [];

  beforeAll(async () => {
    api = createHttpServer((req, res) => {
      calls.push({ path: req.url ?? '', traceparent: req.headers['traceparent'] as string });
      res.setHeader('content-type', 'application/json');
      if (req.url === '/v1/auth/me') {
        res.end(
          JSON.stringify({
            userId: ID,
            audience: 'web',
            stepUpFresh: false,
            aiAllowed: false,
            aiConsent: { ask: false, answer: 'declined', version: 1 },
            linkPending: false,
          }),
        );
      } else {
        res.statusCode = 404;
        res.end('{}');
      }
    });
    await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
    const apiPort = (api.address() as { port: number }).port;
    const port = await freePort();
    webBase = `http://127.0.0.1:${String(port)}`;
    web = startServer(port, {
      API_INTERNAL_ORIGIN: `http://127.0.0.1:${String(apiPort)}`,
      AUTOPILOT_ENV: 'test',
    });
    await waitFor(webBase);
  });
  afterAll(() => {
    web.kill();
    api.close();
  });

  const render = async (headers: Record<string, string> = {}) => {
    const before = calls.length;
    const res = await fetch(`${webBase}/menu`, {
      headers: { cookie: '__Host-ap_session=good', ...headers },
    });
    expect(res.status).toBe(200);
    return calls.slice(before);
  };
  const traceOf = (c: { traceparent: string | undefined }) =>
    TRACEPARENT.exec(c.traceparent ?? '')?.[1];

  it('sends a traceparent on every API call, with one trace id per render', async () => {
    const first = await render();
    const second = await render();
    expect(first.length).toBeGreaterThan(0);
    expect(second.length).toBeGreaterThan(0);
    for (const c of [...first, ...second]) expect(c.traceparent).toMatch(TRACEPARENT);
    expect(new Set(first.map(traceOf)).size).toBe(1);
    expect(new Set(second.map(traceOf)).size).toBe(1);
    expect(traceOf(first[0] ?? { traceparent: undefined })).not.toBe(
      traceOf(second[0] ?? { traceparent: undefined }),
    );
  });

  it('ignores a render trace id the visitor sends', async () => {
    const visitor = 'd'.repeat(32);
    const rendered = await render({
      'x-ap-render-trace': visitor,
      traceparent: `00-${visitor}-${'e'.repeat(16)}-01`,
    });
    expect(rendered.length).toBeGreaterThan(0);
    for (const c of rendered) expect(traceOf(c)).not.toBe(visitor);
  });
});
