/**
 * Durable workflow engine (T-107, ADR-0007): DBOS Transact on our Postgres.
 * Workflow state lives in the `dbos` schema of the system database; inputs are
 * Zod-validated ids and enums only (T-005 S1), so those tables never hold
 * S2/S3 values. Register every workflow before `launchEngine()`.
 */
import { DBOS } from '@dbos-inc/dbos-sdk';

export interface EngineOptions {
  /** Postgres URL for DBOS's own tables (the app database is fine; schema `dbos`). */
  readonly systemDatabaseUrl: string;
  readonly name?: string;
  readonly logLevel?: 'error' | 'warn' | 'info' | 'debug';
  /** Per worker role (`executorIdFor`), so a service recovers only workflows it registered. */
  readonly executorId?: string;
}

export function configureEngine(options: EngineOptions): void {
  DBOS.setConfig({
    name: options.name ?? 'autopilot',
    systemDatabaseUrl: options.systemDatabaseUrl,
    logLevel: options.logLevel ?? 'warn',
    ...(options.executorId === undefined ? {} : { executorID: options.executorId }),
  });
}

/** Starts the engine; DBOS recovers this executor's unfinished workflows here. */
export async function launchEngine(): Promise<void> {
  await DBOS.launch();
}

export async function shutdownEngine(): Promise<void> {
  await DBOS.shutdown();
}
