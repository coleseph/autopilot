import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureResolver, fixtureTransport } from './fixture-transport.js';

let server: Server;
let origin: string;
const seen: string[] = [];
beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push(req.url ?? '');
    res.setHeader('content-type', 'application/json');
    res.end('{"jobs":[]}');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});
afterAll(
  () =>
    new Promise<void>((r) =>
      server.close(() => {
        r();
      }),
    ),
);

const req = (url: string) => ({
  url: new URL(url),
  address: { address: '1.1.1.1', family: 4 as const },
  headers: { 'user-agent': 'AutopilotBot/1.0 (+https://localhost/bot)' },
  signal: AbortSignal.timeout(5000),
});

describe('fixture discovery transport (T-728 D6)', () => {
  it('routes a listed board host to the fixture server', async () => {
    const res = await fixtureTransport(origin)(
      req('https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true'),
    );
    expect(res.status).toBe(200);
    expect(seen.at(-1)).toBe('/boards-api.greenhouse.io/v1/boards/acme/jobs?content=true');
    res.body.resume();
  });

  it('refuses any other host without connecting, and resolves only listed hosts', async () => {
    const before = seen.length;
    await expect(fixtureTransport(origin)(req('https://jobs.example.com/'))).rejects.toMatchObject({
      code: 'host_not_allowed',
    });
    await expect(fixtureTransport(origin)(req('http://api.lever.co/x'))).rejects.toMatchObject({
      code: 'host_not_allowed',
    });
    expect(seen.length).toBe(before);
    await expect(fixtureResolver('api.lever.co')).resolves.toHaveLength(1);
    await expect(fixtureResolver('jobs.example.com')).rejects.toMatchObject({
      code: 'dns_no_answer',
    });
  });
});
