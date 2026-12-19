/** Malware scanning port, an EICAR-only dev scanner and a ClamAV (clamd INSTREAM) adapter. */
import { currentDeployment, type Deployment } from '@autopilot/ats-core';
import net from 'node:net';

export interface ScanResult {
  clean: boolean;
  signature?: string;
  engineVersion: string;
}
export interface Scanner {
  scan(bytes: Uint8Array): Promise<ScanResult>;
}

/** Standard EICAR test string; harmless, recognised by every engine. */
export const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

/**
 * Dev/test scanner: reports every file without the EICAR string as clean, so it must never run in prod.
 * Creation throws when the deployment resolves to prod (T-008 signals); production wires `clamdScanner`.
 */
export function createEicarScanner(deployment: Deployment = currentDeployment()): Scanner {
  if (deployment.isProd) throw new Error('The EICAR-only scanner cannot be used in production');
  return {
    scan(bytes) {
      const found = Buffer.from(bytes).includes(EICAR);
      return Promise.resolve({
        clean: !found,
        ...(found ? { signature: 'Eicar-Test-Signature' } : {}),
        engineVersion: 'eicar-only',
      });
    },
  };
}

export interface ClamdOptions {
  host: string;
  port: number;
  timeoutMs?: number;
}

/** clamd INSTREAM protocol. Fails closed: any error rejects, and the file stays pending. */
export function clamdScanner(opts: ClamdOptions): Scanner {
  return {
    scan: (bytes) =>
      new Promise((resolve, reject) => {
        const socket = net.createConnection({ host: opts.host, port: opts.port });
        socket.setTimeout(opts.timeoutMs ?? 30_000, () =>
          socket.destroy(new Error('clamd timeout')),
        );
        const chunks: Buffer[] = [];
        socket.on('error', reject);
        socket.on('data', (d: Buffer) => chunks.push(d));
        socket.on('close', () => {
          const reply = Buffer.concat(chunks).toString('utf8').replace(/\0/g, '').trim();
          const m = /^stream: (.+) FOUND$/.exec(reply);
          if (m) {
            resolve({ clean: false, signature: m[1] ?? 'unknown', engineVersion: 'clamd' });
            return;
          }
          if (reply === 'stream: OK') {
            resolve({ clean: true, engineVersion: 'clamd' });
            return;
          }
          reject(new Error('clamd returned an unexpected reply'));
        });
        socket.on('connect', () => {
          socket.write('zINSTREAM\0');
          const len = Buffer.alloc(4);
          for (let i = 0; i < bytes.length; i += 64 * 1024) {
            const part = Buffer.from(bytes.subarray(i, i + 64 * 1024));
            len.writeUInt32BE(part.length);
            socket.write(len);
            socket.write(part);
          }
          socket.write(Buffer.alloc(4));
        });
      }),
  };
}
