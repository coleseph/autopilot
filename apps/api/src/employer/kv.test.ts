/**
 * T-965 part 5: the employer process's shared store uses the `emp:` prefix and its own cache user,
 * waits for the connection before boot, and fails closed when the store never comes up.
 */
import { EMPLOYER_KEY_PREFIX, KvUnavailableError, MemoryKv } from '@autopilot/kv';
import { describe, expect, it } from 'vitest';
import { loadEmployerBootConfig } from './config';
import { connectEmployerKv, EmployerKvError, type EmployerKvConnectors } from './kv';

const cfg = (extra: Record<string, string>) =>
  loadEmployerBootConfig({
    ENV: 'test',
    DATABASE_URL: 'postgres://autopilot_employer_login:pw@localhost:5432/autopilot',
    EMPLOYER_WEB_ORIGIN: 'http://localhost:3100',
    EMPLOYER_AUTH_PROVIDER: 'fake',
    EMPLOYER_AUTH_KEY: 'employer-key-'.padEnd(40, 'k'),
    ...extra,
  });

const IAM = {
  KV_URL: 'rediss://cache.autopilot.test:6379',
  KV_KEY_SECRET: 's'.repeat(32),
  KV_USER: 'autopilot-test-employer',
  KV_CACHE_NAME: 'autopilot-test',
  AWS_REGION: 'us-east-1',
};

function recording(fail = false) {
  const seen: { prefix?: string | undefined; username?: string }[] = [];
  const store = { kv: new MemoryKv(), close: () => Promise.resolve() };
  const connectors: EmployerKvConnectors = {
    local: (c) => {
      seen.push({ prefix: c.keyPrefix });
      return store;
    },
    iam: (c) => {
      seen.push({ prefix: c.keyPrefix, username: c.username });
      return fail ? Promise.reject(new Error('unreachable')) : Promise.resolve(store);
    },
  };
  return { seen, connectors };
}

describe('T-965 part 5: employer KV wiring', () => {
  it('T-965 AC 2: the deployed store is the employer cache user under emp:', async () => {
    const r = recording();
    const wired = connectEmployerKv(cfg(IAM), Date.now, r.connectors);
    await wired.ready;
    expect(r.seen).toEqual([{ prefix: EMPLOYER_KEY_PREFIX, username: 'autopilot-test-employer' }]);
    await wired.kv.set('k', 'v', 10);
    expect(await wired.kv.get('k')).toBe('v');
  });

  it('a local Valkey also uses the employer prefix', async () => {
    const r = recording();
    const wired = connectEmployerKv(
      cfg({ KV_URL: 'redis://127.0.0.1:6390', KV_KEY_SECRET: 's'.repeat(32) }),
      Date.now,
      r.connectors,
    );
    await wired.ready;
    expect(r.seen).toEqual([{ prefix: EMPLOYER_KEY_PREFIX }]);
  });

  it('fails the boot and every command when the store never comes up', async () => {
    const wired = connectEmployerKv(cfg(IAM), Date.now, recording(true).connectors);
    await expect(wired.ready).rejects.toBeInstanceOf(EmployerKvError);
    await expect(wired.kv.get('k')).rejects.toBeInstanceOf(KvUnavailableError);
  });
});
