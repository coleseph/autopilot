/**
 * Runs the fake API as a process for the device flows (T-908 layer L4). The e2e app is built with
 * its API origin fixed at build time, so the ports are fixed too: `FAKE_API_PORT` (the app's API,
 * reached from the Android emulator as 10.0.2.2) and `FAKE_CONTROL_PORT` (flows and teardown only).
 * Both bind to 127.0.0.1. It prints `ready` once listening and runs until it is stopped.
 */
import { INSIGHT_SCENARIOS } from '../fixtures/insights.js';
import { INTERVIEW_SCENARIOS } from '../fixtures/interviews.js';
import { startFakeApi } from './server.js';

function port(name: string, fallback: number): number {
  const raw = process.env[name];
  const value = raw === undefined ? fallback : Number(raw);
  if (!Number.isInteger(value) || value < 1024 || value > 65535)
    throw new Error(`${name} must be a port from 1024 to 65535`);
  return value;
}

const api = await startFakeApi([...INSIGHT_SCENARIOS, ...INTERVIEW_SCENARIOS], {
  ports: { api: port('FAKE_API_PORT', 4310), control: port('FAKE_CONTROL_PORT', 4311) },
});
process.stdout.write(`ready api=${api.origin} control=${api.controlOrigin}\n`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void api.close().then(() => process.exit(0));
  });
}
