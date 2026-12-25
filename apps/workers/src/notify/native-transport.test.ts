import {
  createServer,
  type Http2Server,
  type Http2ServerRequest,
  type Http2ServerResponse,
} from 'node:http2';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchFcmTransport, http2ApnsTransport } from './native-transport.js';

describe('FCM transport (T-934)', () => {
  const request = {
    url: 'https://fcm.googleapis.com/v1/projects/autopilot-prod/messages:send',
    headers: { authorization: 'Bearer a' },
    body: '{}',
    timeoutMs: 1000,
  };

  it('posts without following redirects and returns the status and the error body', async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(new Response(JSON.stringify({ error: { details: [] } }), { status: 404 })),
    );
    const res = await fetchFcmTransport(fetchImpl)(request);
    expect(res).toEqual({ status: 404, body: { error: { details: [] } } });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(request.url);
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('error');
  });

  it('answers a body-less status, and fails without leaking the cause', async () => {
    const ok = vi.fn(() => Promise.resolve(new Response('', { status: 200 })));
    expect(await fetchFcmTransport(ok)(request)).toEqual({
      status: 200,
    });
    const down = vi.fn(() =>
      Promise.reject(new Error('connect ECONNREFUSED 10.0.0.1 token=secret')),
    );
    await expect(fetchFcmTransport(down)(request)).rejects.toThrow(/^FCM request failed$/);
  });
});

describe('APNs transport (T-934)', () => {
  let server: Http2Server | undefined;
  afterEach(() => {
    server?.close();
    server = undefined;
  });

  async function start(
    handler: (req: Http2ServerRequest, res: Http2ServerResponse) => void,
  ): Promise<string> {
    const s = createServer();
    s.on('request', handler);
    server = s;
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    return `http://127.0.0.1:${String((s.address() as AddressInfo).port)}`;
  }

  it('sends one HTTP/2 request and reads Apple’s status and reason', async () => {
    const seen: { path: string | undefined; topic: unknown; body: string }[] = [];
    const origin = await start((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        seen.push({ path: req.headers[':path'], topic: req.headers['apns-topic'], body });
        res.writeHead(body.includes('dead') ? 410 : 200, { 'content-type': 'application/json' });
        res.end(body.includes('dead') ? JSON.stringify({ reason: 'Unregistered' }) : '');
      });
    });
    const { transport, close } = http2ApnsTransport({ origin: () => origin });
    const base = { host: 'api.push.apple.com', timeoutMs: 2000 };
    expect(
      await transport({
        ...base,
        path: '/3/device/aa',
        headers: { 'apns-topic': 't' },
        body: '{"a":1}',
      }),
    ).toEqual({ status: 200 });
    expect(
      await transport({
        ...base,
        path: '/3/device/bb',
        headers: { 'apns-topic': 't' },
        body: 'dead',
      }),
    ).toEqual({ status: 410, reason: 'Unregistered' });
    expect(seen.map((s) => s.path)).toEqual(['/3/device/aa', '/3/device/bb']);
    expect(seen[0]?.topic).toBe('t');
    close();
  });

  it('times out a request that gets no answer, with a message that holds no path', async () => {
    const origin = await start(() => undefined);
    const { transport, close } = http2ApnsTransport({ origin: () => origin });
    await expect(
      transport({
        host: 'api.push.apple.com',
        path: '/3/device/secret-token',
        headers: {},
        body: '{}',
        timeoutMs: 100,
      }),
    ).rejects.toThrow(/^APNs request timed out$/);
    close();
  });
});
