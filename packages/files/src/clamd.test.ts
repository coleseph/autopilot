/** clamd VERSION parsing and the live call against a fake clamd (T-718 signature age). */
import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { CLAMD_VERSION_MAX_BYTES, clamdScanner, parseClamdVersion } from './scanner.js';

describe('parseClamdVersion', () => {
  it('reads the signature build time as UTC', () => {
    expect(parseClamdVersion('ClamAV 1.3.1/27123/Mon Dec 22 10:00:00 2026')?.toISOString()).toBe(
      '2026-12-22T10:00:00.000Z',
    );
  });

  it('accepts a space-padded day', () => {
    expect(
      parseClamdVersion('ClamAV 1.4.0/27001/Fri Dec  4 03:04:05 2026\0'.replace('\0', '')),
    ).toEqual(new Date('2026-12-04T03:04:05Z'));
  });

  it.each([
    '',
    'ClamAV 1.3.1',
    'ClamAV 1.3.1/27123',
    'ClamAV 1.3.1/x/Mon Dec 22 10:00:00 2026',
    'stream: OK',
  ])('is null for %j', (reply) => {
    expect(parseClamdVersion(reply)).toBeNull();
  });

  it('finishes quickly on a long hostile reply', () => {
    const t0 = performance.now();
    parseClamdVersion(`ClamAV ${'1'.repeat(100_000)}/${' '.repeat(100_000)}`);
    expect(performance.now() - t0).toBeLessThan(200);
  });
});

describe('clamdScanner.signaturesAt', () => {
  const servers: net.Server[] = [];
  afterEach(() => {
    for (const s of servers.splice(0)) s.close();
  });

  const fake = async (
    reply: string,
  ): Promise<{ host: string; port: number; got: () => string }> => {
    let got = '';
    const server = net.createServer((c) => {
      c.on('data', (d) => {
        got += d.toString('latin1');
        c.end(`${reply}\0`);
      });
    });
    servers.push(server);
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    return { host: '127.0.0.1', port: (server.address() as net.AddressInfo).port, got: () => got };
  };

  it('sends zVERSION and returns the parsed date', async () => {
    const f = await fake('ClamAV 1.3.1/27123/Mon Dec 22 10:00:00 2026');
    const at = await clamdScanner({ host: f.host, port: f.port }).signaturesAt?.();
    expect(f.got()).toBe('zVERSION\0');
    expect(at).toEqual(new Date('2026-12-22T10:00:00Z'));
  });

  it('destroys the socket and rejects when the reply passes the cap', async () => {
    const f = await fake('x'.repeat(CLAMD_VERSION_MAX_BYTES + 1));
    const t0 = performance.now();
    await expect(clamdScanner({ host: f.host, port: f.port }).signaturesAt?.()).rejects.toThrow(
      /too long/,
    );
    expect(performance.now() - t0).toBeLessThan(1_000);
  });

  it('reads a reply right at the cap', async () => {
    const line = 'ClamAV 1.3.1/27123/Mon Dec 22 10:00:00 2026';
    const f = await fake(line + ' '.repeat(CLAMD_VERSION_MAX_BYTES - line.length - 1));
    expect(await clamdScanner({ host: f.host, port: f.port }).signaturesAt?.()).toEqual(
      new Date('2026-12-22T10:00:00Z'),
    );
  });

  it('rejects when clamd is unreachable', async () => {
    const f = await fake('x');
    servers[0]?.close();
    await expect(clamdScanner({ host: f.host, port: f.port }).signaturesAt?.()).rejects.toThrow();
  });
});
