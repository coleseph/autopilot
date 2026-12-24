/**
 * Durable workflow engine (T-107, ADR-0007): DBOS Transact on our Postgres.
 * Workflow state lives in the `dbos` schema of the system database; inputs are
 * Zod-validated ids and enums only (T-005 S1), so those tables never hold
 * S2/S3 values. Register every workflow before `launchEngine()`.
 */
import { DBOS } from '@dbos-inc/dbos-sdk';
import type { createPool } from '@autopilot/db';

type Pool = ReturnType<typeof createPool>;

export interface EngineOptions {
  /** Postgres URL for DBOS's own tables (the app database is fine; schema `dbos`). */
  readonly systemDatabaseUrl: string;
  readonly name?: string;
  readonly logLevel?: 'error' | 'warn' | 'info' | 'debug';
  /** Per worker role (`executorIdFor`), so a service recovers only workflows it registered. */
  readonly executorId?: string;
  /**
   * Our own pool for the system database (T-702): it authenticates with an IAM token per connection.
   * DBOS uses it instead of building one from the URL.
   */
  readonly systemDatabasePool?: Pool;
  /**
   * False in deployed services: the migrate task initialises the `dbos` schema once, and launch only
   * verifies it. Two workers racing to create it deadlock, and the service role has no DDL rights.
   */
  readonly runMigrations?: boolean;
}

export function configureEngine(options: EngineOptions): void {
  DBOS.setConfig({
    name: options.name ?? 'autopilot',
    systemDatabaseUrl: options.systemDatabaseUrl,
    logLevel: options.logLevel ?? 'warn',
    ...(options.executorId === undefined ? {} : { executorID: options.executorId }),
    ...(options.systemDatabasePool === undefined
      ? {}
      : { systemDatabasePool: options.systemDatabasePool }),
    ...(options.runMigrations === undefined ? {} : { runMigrations: options.runMigrations }),
  });
}

/** Starts the engine; DBOS recovers this executor's unfinished workflows here. */
export async function launchEngine(): Promise<void> {
  await DBOS.launch();
}

export async function shutdownEngine(): Promise<void> {
  await DBOS.shutdown();
}

/**
 * Re-queues the unfinished workflows of other executors (a slot nobody holds any more) so this process
 * runs them. Returns how many it took over.
 */
export async function recoverExecutors(executorIds: string[]): Promise<number> {
  const handles = await DBOS.recoverWorkflows(executorIds);
  return handles.length;
}
