/**
 * Worker health endpoint (T-701 AC 1). The workers serve no traffic, so this is the only listener:
 *
 * - `GET /healthz`: 200 while the process runs.
 * - `GET /readyz`: 200 once the engine has launched and the database answers; 503 before that,
 *   while stopping, or when the ping fails or takes longer than `pingTimeoutMs`.
 *
 * Bodies carry a status word only. Anything else is 404.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface HealthState {
  ready: boolean;
  stopping: boolean;
}

export interface HealthServer {
  readonly state: HealthState;
  readonly port: number;
  close(): Promise<void>;
}

export interface HealthOptions {
  readonly host: string;
  readonly port: number;
  readonly ping: () => Promise<void>;
  readonly pingTimeoutMs?: number;
}

async function pingWithin(ping: () => Promise<void>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => {
      resolve(false);
    }, ms);
  });
  try {
    return await Promise.race([ping().then(() => true), late]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function startHealthServer(opts: HealthOptions): Promise<HealthServer> {
  const state: HealthState = { ready: false, stopping: false };
  const server: Server = createServer((req, res) => {
    const reply = (status: number, word: string) => {
      res.writeHead(status, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
      res.end(word);
    };
    if (req.method !== 'GET') {
      reply(404, 'not found');
      return;
    }
    if (req.url === '/healthz') {
      reply(200, 'ok');
      return;
    }
    if (req.url !== '/readyz') {
      reply(404, 'not found');
      return;
    }
    if (!state.ready || state.stopping) {
      reply(503, 'not ready');
      return;
    }
    // pingWithin never rejects; the catch only keeps a reply bug from going unhandled.
    pingWithin(opts.ping, opts.pingTimeoutMs ?? 2000)
      .then((ok) => {
        reply(ok ? 200 : 503, ok ? 'ready' : 'not ready');
      })
      .catch(() => {
        res.destroy();
      });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, opts.host, () => {
      server.off('error', reject);
      resolve();
    });
  });
  return {
    state,
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  };
}
