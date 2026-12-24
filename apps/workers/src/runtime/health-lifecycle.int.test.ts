/**
 * T-718 AC 4 (design §3.5): a worker task reports ready only once the workflow engine has launched,
 * and stops reporting ready as soon as it starts to stop, before the engine shuts down. ECS uses
 * /readyz as the container health check, so a task that is recovering workflows or draining is
 * never sent work and never killed for being slow to start. /healthz answers throughout.
 * Real Postgres; the engine is a stand-in whose launch and shutdown the test releases.
 */
import { createServer } from 'node:net';
import type { DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import { createLogger } from '@autopilot/observability';
import { captureLogs } from '@autopilot/observability/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { runWorkerProcess } from './main.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      s.close(() => {
        resolve(typeof addr === 'object' && addr !== null ? addr.port : 0);
      });
    });
  });
const status = async (port: number, path: string) =>
  (await fetch(`http://127.0.0.1:${String(port)}${path}`)).status;
const until = async (check: () => Promise<boolean>, ms = 5000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return false;
};
const stub = (name: string) => ({
  name,
  start: () => Promise.resolve(name),
  run: () => Promise.resolve(null),
});
const gate = () => {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((r) => {
    open = r;
  });
  return { open, opened };
};

describe.skipIf(DATABASE_URL === undefined)('worker readiness (T-718 AC 4)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 2 });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('/readyz is 503 until the engine launches, 200 while running, 503 once stopping', async () => {
    const port = await freePort();
    const launch = gate();
    const shutdown = gate();
    const launched = { value: false };
    const log = createLogger({
      service: 'workers',
      env: 'test',
      version: 'x',
      destination: captureLogs().stream,
    });
    const starting = runWorkerProcess({
      env: { WORKER_ROLE: 'privacy', DATABASE_URL: 'postgres://unused/x' },
      // The export topics are enough: the privacy role refuses to start with no topic.
      build: () => ({
        data,
        workflows: {
          dataExport: stub('privacy.export'),
          exportDownloadCleanup: stub('privacy.export_download_cleanup'),
        },
      }),
      engine: {
        configure: () => undefined,
        launch: async () => {
          await launch.opened;
          launched.value = true;
        },
        shutdown: () => shutdown.opened,
      },
      health: {
        host: '127.0.0.1',
        port,
        ping: () => tdb.pool.query('SELECT 1').then(() => undefined),
      },
      log,
      idleMs: 20,
    });

    // Recovering workflows: alive, not ready.
    expect(await until(async () => (await status(port, '/healthz').catch(() => 0)) === 200)).toBe(
      true,
    );
    expect(await status(port, '/readyz')).toBe(503);
    expect(launched.value).toBe(false);

    launch.open();
    const running = await starting;
    expect(await until(async () => (await status(port, '/readyz')) === 200)).toBe(true);

    // Stopping: ready goes to 503 before the engine has shut down.
    const stopped = running.stop();
    expect(await until(async () => (await status(port, '/readyz')) === 503)).toBe(true);
    expect(await status(port, '/healthz')).toBe(200);
    shutdown.open();
    await stopped;
    await expect(status(port, '/healthz')).rejects.toThrow();
  });
});
