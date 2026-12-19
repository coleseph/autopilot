/**
 * The Node HTTPS transport connects to the pinned address and never asks DNS
 * (T-301 S1, DNS rebinding). Uses a throwaway self-signed cert made with openssl;
 * skipped where openssl is missing.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { nodeHttpsTransport, pinnedLookup } from '../transport.js';

const HOST = 'pinned.autopilot-test.invalid';

function makeCert(): { key: string; cert: string } | undefined {
  const dir = mkdtempSync(join(tmpdir(), 't301-'));
  try {
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '1',
        '-subj',
        `/CN=${HOST}`,
        '-addext',
        `subjectAltName=DNS:${HOST}`,
        '-keyout',
        join(dir, 'key.pem'),
        '-out',
        join(dir, 'cert.pem'),
      ],
      { stdio: 'ignore' },
    );
    return {
      key: readFileSync(join(dir, 'key.pem'), 'utf8'),
      cert: readFileSync(join(dir, 'cert.pem'), 'utf8'),
    };
  } catch {
    return undefined;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const tls = makeCert();

describe.skipIf(tls === undefined)('nodeHttpsTransport', () => {
  let server: Server;
  let port = 0;
  const seen: { host: string | undefined; ua: string | undefined }[] = [];

  beforeAll(async () => {
    server = createServer({ key: tls?.key, cert: tls?.cert }, (req, res) => {
      seen.push({ host: req.headers.host, ua: req.headers['user-agent'] });
      res.writeHead(200, { 'content-type': 'text/plain', etag: '"e1"' });
      res.end('pinned-ok');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    await new Promise<void>((resolve) =>
      server.close(() => {
        resolve();
      }),
    );
  });

  it('reaches the pinned address for a name DNS cannot resolve, with SNI and cert checks intact', async () => {
    const transport = nodeHttpsTransport({ ca: tls?.cert ?? '' });
    const res = await transport({
      url: new URL(`https://${HOST}:${String(port)}/x`),
      address: { address: '127.0.0.1', family: 4 },
      headers: { 'user-agent': 'AutopilotBot/0.1 (+https://autopilot.example/bot)' },
      signal: AbortSignal.timeout(5000),
    });
    const chunks: Buffer[] = [];
    for await (const c of res.body) chunks.push(c as Buffer);
    expect(res.status).toBe(200);
    expect(res.headers['etag']).toBe('"e1"');
    expect(Buffer.concat(chunks).toString()).toBe('pinned-ok');
    expect(seen[0]?.host).toBe(`${HOST}:${String(port)}`);
  });

  it('rejects a certificate that does not match the URL host', async () => {
    const transport = nodeHttpsTransport({ ca: tls?.cert ?? '' });
    await expect(
      transport({
        url: new URL(`https://other.autopilot-test.invalid:${String(port)}/`),
        address: { address: '127.0.0.1', family: 4 },
        headers: {},
        signal: AbortSignal.timeout(5000),
      }),
    ).rejects.toThrow();
  });
});

describe('pinnedLookup', () => {
  it('answers every lookup form with the pinned address', () => {
    const lookup = pinnedLookup({ address: '93.184.216.34', family: 4 });
    lookup('anything.example', { all: true }, (err, addresses) => {
      expect(err).toBeNull();
      expect(addresses).toEqual([{ address: '93.184.216.34', family: 4 }]);
    });
    lookup('anything.example', {}, (err, address, family) => {
      expect(err).toBeNull();
      expect([address, family]).toEqual(['93.184.216.34', 4]);
    });
  });
});
