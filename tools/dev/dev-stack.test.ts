import { loadBootConfig } from '../../apps/api/src/config.js';
import { loadWorkerConfig } from '../../apps/workers/src/runtime/config.js';
import { describe, expect, it } from 'vitest';
import { DEV_EMAIL, mergeSecrets, SECRET_NAMES, stackSpecs } from './dev-stack.js';

const DB = 'postgres://autopilot@127.0.0.1:54329/autopilot_dev';

describe('pnpm dev:stack (T-701 AC 5)', () => {
  it('generates every missing secret once and keeps the ones already saved', () => {
    const first = mergeSecrets('');
    expect(first.changed).toBe(true);
    expect(Object.keys(first.secrets).sort()).toEqual([...SECRET_NAMES].sort());
    const saved = SECRET_NAMES.map((n) => `${n}=${first.secrets[n]}`).join('\n');
    expect(mergeSecrets(`# comment\n${saved}\n`)).toEqual({
      secrets: first.secrets,
      changed: false,
    });
    const partial = mergeSecrets(`AUTH_GRANT_KEY=${first.secrets.AUTH_GRANT_KEY}`);
    expect(partial.changed).toBe(true);
    expect(partial.secrets.AUTH_GRANT_KEY).toBe(first.secrets.AUTH_GRANT_KEY);
    expect(partial.secrets.LOCAL_KMS_SEED).not.toBe(first.secrets.LOCAL_KMS_SEED);
  });

  it('gives each process an environment its own boot config accepts, sharing one KMS seed', () => {
    const { secrets } = mergeSecrets('');
    const specs = stackSpecs(DB, secrets);
    expect(specs.map((s) => s.name)).toEqual(['api', 'general', 'privacy', 'web']);
    const byName = new Map(specs.map((s) => [s.name, s.env]));

    const api = loadBootConfig(byName.get('api'));
    expect(byName.get('web')?.CLIENT_ASSERTION_KEYS).toBe(byName.get('api')?.CLIENT_ASSERTION_KEYS);
    expect(api.CLIENT_ASSERTION_KEYS).toHaveLength(1);
    expect(api).toMatchObject({ ENV: 'dev', AUTH_PROVIDER: 'fake', AUTH_DEV_EMAIL: DEV_EMAIL });
    for (const role of ['general', 'privacy'] as const) {
      const worker = loadWorkerConfig(byName.get(role));
      expect(worker.WORKER_ROLE).toBe(role);
      expect(Buffer.from(worker.LOCAL_KMS_SEED ?? [])).toEqual(
        Buffer.from(api.LOCAL_KMS_SEED ?? [1]),
      );
    }
    // The privacy worker starts after the general one: concurrent DBOS initialisation deadlocks.
    expect(specs.filter((s) => s.stage === 2).map((s) => s.name)).toEqual(['privacy']);
    // Distinct health ports: the workers both default to 8081.
    const ports = specs.map((s) => new URL(s.ready).port);
    expect(new Set(ports).size).toBe(ports.length);
    // The web app receives one secret only: the key that signs the visitor address for the API (T-802),
    // the same value the API verifies with.
    expect(Object.keys(byName.get('web') ?? {}).sort()).toEqual([
      'API_INTERNAL_ORIGIN',
      'CLIENT_ASSERTION_KEYS',
      'NEXT_PUBLIC_API_ORIGIN',
      'NEXT_TELEMETRY_DISABLED',
    ]);
  });
});
