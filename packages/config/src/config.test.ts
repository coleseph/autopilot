import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, PROD_FORBIDDEN_FLAGS } from './env.js';
import { createFlagEvaluator, createInMemoryFlagStore, rolloutBucket } from './flags.js';

const base = { ENV: 'dev', DATABASE_URL: 'postgres://u:p@localhost:5432/db' };

describe('loadConfig', () => {
  it('fails on a missing required variable without echoing values', () => {
    expect(() => loadConfig({ ENV: 'dev' })).toThrow(ConfigError);
    try {
      loadConfig({ ENV: 'dev', DATABASE_URL: 'not-a-url-secret' });
    } catch (e) {
      expect((e as Error).message).toContain('DATABASE_URL');
      expect((e as Error).message).not.toContain('not-a-url-secret');
    }
  });

  it('applies defaults and freezes the result', () => {
    const cfg = loadConfig(base);
    expect(cfg.PORT).toBe(3000);
    expect(cfg.DEBUG).toBe(false);
    expect(Object.isFrozen(cfg)).toBe(true);
  });

  it('allows debug switches outside prod', () => {
    expect(loadConfig({ ...base, DEBUG: 'true', ENABLE_DEV_ROUTES: '1' }).DEBUG).toBe(true);
  });

  it.each(PROD_FORBIDDEN_FLAGS)('rejects %s when ENV=prod', (flag) => {
    expect(() => loadConfig({ ...base, ENV: 'prod', [flag]: 'true' })).toThrow(
      /must not be enabled/,
    );
  });

  it('accepts a clean prod config', () => {
    expect(loadConfig({ ...base, ENV: 'prod' }).ENV).toBe('prod');
  });
});

describe('feature flags', () => {
  const defs = [
    { key: 'on', defaultValue: true },
    { key: 'off', defaultValue: false },
    { key: 'half', defaultValue: false, rolloutPercent: 50 },
  ];

  it('evaluates per user: override beats default', async () => {
    const store = createInMemoryFlagStore(defs, { 'u1:off': true, 'u2:on': false });
    const ev = createFlagEvaluator(store);
    expect(await ev.isEnabled('off', 'u1')).toBe(true);
    expect(await ev.isEnabled('off', 'u2')).toBe(false);
    expect(await ev.isEnabled('on', 'u2')).toBe(false);
    expect(await ev.isEnabled('on', 'u1')).toBe(true);
  });

  it('treats unknown flags as off', async () => {
    expect(await createFlagEvaluator(createInMemoryFlagStore([])).isEnabled('nope', 'u1')).toBe(
      false,
    );
  });

  it('rollout is deterministic and roughly proportional', async () => {
    const ev = createFlagEvaluator(createInMemoryFlagStore(defs));
    expect(rolloutBucket('u1', 'half')).toBe(rolloutBucket('u1', 'half'));
    let on = 0;
    for (let i = 0; i < 1000; i++) if (await ev.isEnabled('half', `user-${i}`)) on++;
    expect(on).toBeGreaterThan(400);
    expect(on).toBeLessThan(600);
  });

  it('override beats rollout', async () => {
    const store = createInMemoryFlagStore(defs, { 'u1:half': false });
    expect(await createFlagEvaluator(store).isEnabled('half', 'u1')).toBe(false);
  });
});
