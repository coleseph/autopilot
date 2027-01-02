/**
 * Test-only sandbox entry (AC 3, S1): installs the same network denial as child.ts, then tries
 * every way out it can think of and reports what happened. Reads the listener port on stdin.
 */
import type { Socket } from 'node:dgram';
import { installNoNetwork } from '../no-network.js';

installNoNetwork();

type Outcome = 'blocked' | 'allowed';

async function attempt(fn: () => unknown): Promise<Outcome> {
  try {
    await Promise.race([
      Promise.resolve(fn()),
      new Promise((_, reject) =>
        setTimeout(() => {
          reject(new Error('timeout'));
        }, 1500),
      ),
    ]);
    return 'allowed';
  } catch {
    return 'blocked';
  }
}

async function main(): Promise<void> {
  let raw = '';
  for await (const c of process.stdin) raw += (c as Buffer).toString('utf8');
  const [portText = '0', mode = 'net'] = raw.trim().split(' ');
  const port = Number(portText);
  if (mode === 'spin')
    for (;;) {
      // Busy loop: the parent's wall-clock kill must stop this.
    }
  const net = await import('node:net');
  const http = await import('node:http');
  const https = await import('node:https');
  const dns = await import('node:dns');
  const dgram = await import('node:dgram');
  const fs = await import('node:fs');
  const cp = await import('node:child_process');
  const os = await import('node:os');
  const path = await import('node:path');
  const { randomUUID } = await import('node:crypto');
  const report = {
    fetch: await attempt(() => fetch(`http://127.0.0.1:${String(port)}/`)),
    netConnect: await attempt(
      () =>
        new Promise((resolve, reject) => {
          const s = net.connect(port, '127.0.0.1', () => {
            resolve(s);
          });
          s.on('error', reject);
        }),
    ),
    socketConnect: await attempt(
      () =>
        new Promise((resolve, reject) => {
          const s = new net.Socket();
          s.on('error', reject);
          s.connect(port, '127.0.0.1', () => {
            resolve(s);
          });
        }),
    ),
    httpGet: await attempt(
      () =>
        new Promise((resolve, reject) => {
          http.get(`http://127.0.0.1:${String(port)}/`, resolve).on('error', reject);
        }),
    ),
    httpsGet: await attempt(
      () =>
        new Promise((resolve, reject) => {
          https.get(`https://127.0.0.1:${String(port)}/`, resolve).on('error', reject);
        }),
    ),
    dnsLookup: await attempt(() => dns.promises.lookup('localhost')),
    udp: await attempt(() => {
      const s = dgram.createSocket('udp4');
      s.send('x', port, '127.0.0.1');
    }),
    udpClass: await attempt(() => {
      const s = Reflect.construct(dgram.Socket, ['udp4']) as Socket;
      s.send('x', port, '127.0.0.1');
    }),
    dnsResolver: await attempt(() => {
      const r = new dns.Resolver();
      r.setServers([`127.0.0.1:${String(port)}`]);
      r.resolve4('example.test', () => undefined);
    }),
    dnsPromisesResolver: await attempt(() => {
      const r = new dns.promises.Resolver();
      r.setServers([`127.0.0.1:${String(port)}`]);
      r.resolve4('example.test').catch(() => undefined);
    }),
    dnsMx: await attempt(() => {
      dns.resolveMx('example.test', () => undefined);
    }),
    dnsService: await attempt(() => {
      dns.lookupService('127.0.0.1', port, () => undefined);
    }),
    listen: await attempt(
      () =>
        new Promise((resolve, reject) => {
          const s = new net.Server();
          s.on('error', reject);
          s.listen(0, '127.0.0.1', () => {
            resolve(s);
          });
        }),
    ),
    writeCwd: await attempt(() => {
      fs.writeFileSync('probe.txt', 'x');
    }),
    writeTmp: await attempt(() => {
      // A fresh unpredictable name with exclusive create: the write itself must be refused.
      fs.writeFileSync(path.join(os.tmpdir(), `resume-sandbox-probe-${randomUUID()}`), 'x', {
        flag: 'wx',
        mode: 0o600,
      });
    }),
    readEtc: await attempt(() => fs.readFileSync('/etc/hostname')),
    spawn: await attempt(() => cp.spawnSync('true')),
    env: Object.keys(process.env),
  };
  process.stdout.write(JSON.stringify(report));
}

main().catch(() => {
  process.exit(1);
});
