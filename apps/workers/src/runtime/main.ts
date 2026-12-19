/**
 * Process entry for both worker services (ADR-0026). The deploy composition passes `build`, which
 * creates the services for the role (database, gateway, mail, S3) and defines its workflows; this
 * file owns the boot order (see `startWorker`) and a clean stop on SIGTERM.
 */
import { runDrainLoop, startWorker, type StartWorkerOptions } from './start.js';

export async function main(
  build: StartWorkerOptions['build'],
  env: StartWorkerOptions['env'] = process.env,
): Promise<void> {
  const worker = await startWorker({ env, build });
  const stop = new AbortController();
  process.once('SIGTERM', () => {
    stop.abort();
  });
  await runDrainLoop(worker, stop.signal);
  await worker.stop();
}
