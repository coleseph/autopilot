/**
 * The web server's logs in a production build (T-817, F-43): a thrown error becomes one structured
 * line whose digest is the reference the person sees, nothing from the error text reaches stdout,
 * and no raw console output is left.
 */
import type { ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freePort, startServer, stdoutLines, waitFor } from './support/harness.js';

let server: ChildProcess;
let base = '';

beforeAll(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${String(port)}`;
  server = startServer(port, { AUTOPILOT_ENV: 'test', AUTOPILOT_E2E_SESSION: '1' });
  await waitFor(base);
}, 120_000);

afterAll(() => {
  server.kill();
});

async function waitForLine(
  match: (l: Record<string, unknown>) => boolean,
): Promise<Record<string, unknown>> {
  for (let i = 0; i < 100; i++) {
    for (const raw of stdoutLines(server)) {
      try {
        const line = JSON.parse(raw) as Record<string, unknown>;
        if (match(line)) return line;
      } catch {
        // not a JSON line: checked separately
      }
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`no matching line in: ${stdoutLines(server).join('\n')}`);
}

describe('server errors in a production build', () => {
  it('T-817 AC 1 and 2: a thrown error is one structured line with a digest and a trace id, without its text, and the digest on the page finds it', async () => {
    const res = await fetch(`${base}/e2e-throw`);
    const html = await res.text();
    expect(res.status).toBe(500);
    const line = await waitForLine((l) => l.event === 'web_request_error');
    expect(line).toMatchObject({
      level: 'error',
      service: 'web',
      route: '/e2e-throw',
      routeType: 'render',
      errorClass: 'Error',
    });
    expect(String(line.traceId)).toMatch(/^[0-9a-f]{32}$/);
    const all = stdoutLines(server).join('\n');
    expect(all).not.toContain('PLANTEDSECRET');
    expect(all).not.toContain('jane.doe@example.com');
    expect(all).not.toContain('planted failure');
    expect(html).not.toContain('PLANTEDSECRET');
    // T-817 AC 2: the digest on the page finds that line.
    const shown = /digest\\?":\\?"([^"\\]+)/.exec(html)?.[1];
    expect(shown, `the error page shows a digest: ${html.slice(-600)}`).toBeDefined();
    expect(line.digest).toBe(shown);
  });

  it('T-817 AC 4: every line the server writes after it starts is structured', async () => {
    await fetch(`${base}/e2e-throw`);
    await waitForLine((l) => l.event === 'web_request_error');
    const raw = stdoutLines(server).filter((l) => {
      try {
        JSON.parse(l);
        return false;
      } catch {
        return true;
      }
    });
    // The start-up banner is printed before the server's own code runs; nothing else is.
    expect(raw.filter((l) => !/Next\.js|Local:|Network:|Ready|Starting|▲|✓/.test(l))).toEqual([]);
  });
});

describe('client error beacon in a production build', () => {
  const post = (body: string, headers: Record<string, string> = {}): Promise<Response> =>
    fetch(`${base}/beacon/error`, {
      method: 'POST',
      headers: { origin: base, 'content-type': 'application/json', ...headers },
      body,
    });

  it('T-817 AC 1: logs the error class and the route, nothing else, and refuses what is not exactly that', async () => {
    const ok = await post(
      JSON.stringify({
        errorClass: 'ChunkLoadError',
        route: '/applications/12345?email=jane@example.com',
      }),
    );
    expect(ok.status).toBe(204);
    const line = await waitForLine((l) => l.event === 'web_client_error');
    expect(line).toMatchObject({
      errorClass: 'ChunkLoadError',
      route: '/applications/:id',
      level: 'warn',
    });
    expect(stdoutLines(server).join('\n')).not.toContain('jane@example.com');
    // A report that names a phone page (/m/*) is acknowledged and dropped (T-902 keeps secrets in the URL).
    expect((await post('{"errorClass":"PhoneError","route":"/m/callback"}')).status).toBe(204);
    await new Promise((r) => setTimeout(r, 300));
    expect(stdoutLines(server).join('\n')).not.toContain('PhoneError');
    expect((await post('{"errorClass":"Error","route":"/","message":"x"}')).status).toBe(400);
    expect((await post('x'.repeat(600))).status).toBe(413);
    expect((await post('{}', { origin: 'https://evil.example' })).status).toBe(403);
  });
});

describe('one trace id per request', () => {
  let api: Server;
  let web: ChildProcess;
  let webBase = '';
  const sent: { path: string; traceparent: string | undefined }[] = [];

  beforeAll(async () => {
    api = createServer((req, res) => {
      sent.push({
        path: req.url ?? '',
        traceparent: Array.isArray(req.headers.traceparent)
          ? req.headers.traceparent[0]
          : req.headers.traceparent,
      });
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ audience: 'web', userId: 'trace-user', linkPending: false }));
    });
    await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
    const addr = api.address();
    const apiPort = typeof addr === 'object' && addr ? addr.port : 0;
    const port = await freePort();
    webBase = `http://127.0.0.1:${String(port)}`;
    web = startServer(port, {
      AUTOPILOT_ENV: 'test',
      API_INTERNAL_ORIGIN: `http://127.0.0.1:${String(apiPort)}`,
    });
    await waitFor(webBase);
  }, 120_000);

  afterAll(() => {
    web.kill();
    api.close();
  });

  it('T-817 AC 1: the error line and the API call of the same request share one trace id, and a browser traceparent is replaced', async () => {
    const browser = `00-${'c'.repeat(32)}-${'d'.repeat(16)}-01`;
    await fetch(`${webBase}/e2e-throw`, {
      headers: { cookie: '__Host-ap_session=x', traceparent: browser },
    });
    const call = sent.find((s) => s.path === '/v1/auth/me');
    const id = /^00-([0-9a-f]{32})-[0-9a-f]{16}-01$/.exec(call?.traceparent ?? '')?.[1];
    expect(id, 'the API call carries a traceparent').toBeDefined();
    expect(id).not.toBe('c'.repeat(32));
    for (let i = 0; i < 100 && !stdoutLines(web).some((l) => l.includes('web_request_error')); i++)
      await new Promise((r) => setTimeout(r, 100));
    const line = stdoutLines(web)
      .filter((l) => l.startsWith('{'))
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .find((l) => l.event === 'web_request_error');
    expect(line?.traceId).toBe(id);
  });
});
