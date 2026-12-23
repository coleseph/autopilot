import { request } from 'node:http';
import { networkInterfaces } from 'node:os';
import { connect } from 'node:net';
import { FIXTURE_NETWORK_HOSTS } from '@autopilot/config';
import { afterEach, describe, expect, it } from 'vitest';
import type { DevObjectDir } from '@autopilot/files';
import { startSystemFixtures, type SystemFixtures } from '../src/index.js';

let fx: SystemFixtures | undefined;
afterEach(async () => {
  await fx?.close();
  fx = undefined;
});

describe('the fixture server', () => {
  it('listens on 127.0.0.1 only', async () => {
    fx = await startSystemFixtures();
    expect(fx.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const port = Number(new URL(fx.origin).port);
    const refused = (host: string): Promise<unknown> =>
      new Promise((resolve) => {
        const s = connect({ host, port, timeout: 2000 }, () => {
          s.destroy();
          resolve('connected');
        });
        s.on('error', (e: NodeJS.ErrnoException) => {
          resolve(e.code);
        });
        s.on('timeout', () => {
          s.destroy();
          resolve('timeout');
        });
      });
    // Not bound to a wildcard address: the IPv6 loopback and this machine's own address refuse.
    expect(['ECONNREFUSED', 'EADDRNOTAVAIL', 'EAFNOSUPPORT']).toContain(await refused('::1'));
    const own = Object.values(networkInterfaces())
      .flat()
      .find((i) => i !== undefined && i.family === 'IPv4' && !i.internal);
    if (own !== undefined) expect(await refused(own.address)).not.toBe('connected');
  });

  it('answers an unknown first segment with 404 and records it as a miss', async () => {
    fx = await startSystemFixtures();
    for (const path of [
      '/evil.example/x',
      '/',
      '/gmail.googleapis.com.evil.example/gmail/v1/users/me/profile',
    ])
      expect((await fetch(`${fx.origin}${path}`)).status).toBe(404);
    expect(fx.misses).toEqual(['evil.example', '', 'gmail.googleapis.com.evil.example']);
    expect(fx.served.size).toBe(0);
  });

  it('matches hosts exactly, in lower case, from the shared list', async () => {
    fx = await startSystemFixtures();
    expect([...FIXTURE_NETWORK_HOSTS]).toContain('api.lever.co');
    expect((await fetch(`${fx.origin}/API.LEVER.CO/v0/postings/x`)).status).toBe(404); // known host, unknown board
    expect(fx.served.get('api.lever.co')).toBe(1);
    expect((await fetch(`${fx.origin}/api.lever.co.evil.example/v0/postings/x`)).status).toBe(404);
    expect(fx.served.get('api.lever.co')).toBe(1);
  });

  it('refuses a foreign Host header and unsupported methods', async () => {
    fx = await startSystemFixtures();
    const port = Number(new URL(fx.origin).port);
    const status = await new Promise<number>((resolve, reject) => {
      const r = request(
        {
          host: '127.0.0.1',
          port,
          path: '/api.lever.co/v0/postings/x',
          headers: { host: 'evil.example' },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      r.on('error', reject);
      r.end();
    });
    expect(status).toBe(421);
    expect(
      (await fetch(`${fx.origin}/api.lever.co/v0/postings/x`, { method: 'DELETE' })).status,
    ).toBe(405);
    expect(
      (await fetch(`${fx.origin}/api.lever.co/v0/postings/x`, { method: 'POST' })).status,
    ).toBe(405);
    expect(fx.served.size).toBe(0);
  });

  it('delegates /objects to the object directory, and 404s without one', async () => {
    fx = await startSystemFixtures();
    expect((await fetch(`${fx.origin}/objects/clean/k`)).status).toBe(404);
    expect(fx.misses).toEqual(['objects']);
    await fx.close();

    const seen: { method: string; url: string; type: string | undefined; bytes: number }[] = [];
    const objectDir: Pick<DevObjectDir, 'serve'> = {
      serve(method, url, headers, body) {
        seen.push({
          method,
          url: url.pathname + url.search,
          type: headers['content-type'],
          bytes: body.byteLength,
        });
        return Promise.resolve({
          status: 200,
          body: new TextEncoder().encode('ok'),
          headers: { 'x-test': '1' },
        });
      },
    };
    fx = await startSystemFixtures({ objectDir });
    const put = await fetch(`${fx.origin}/objects/quarantine/users/u/f?sig=1`, {
      method: 'PUT',
      headers: { 'content-type': 'application/pdf' },
      body: new Uint8Array(5),
    });
    expect(put.status).toBe(200);
    expect(put.headers.get('x-test')).toBe('1');
    expect(await put.text()).toBe('ok');
    expect(seen).toEqual([
      {
        method: 'PUT',
        url: '/objects/quarantine/users/u/f?sig=1',
        type: 'application/pdf',
        bytes: 5,
      },
    ]);
    expect((await fetch(`${fx.origin}/objects/clean/k`, { method: 'DELETE' })).status).toBe(405);
    expect(fx.misses).toEqual([]);
  });

  it('honours a given port', async () => {
    const probe = await startSystemFixtures();
    const port = Number(new URL(probe.origin).port);
    await probe.close();
    fx = await startSystemFixtures({ port });
    expect(fx.origin).toBe(`http://127.0.0.1:${String(port)}`);
  });
});
