import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, PROD_FORBIDDEN_FLAGS } from './env.js';
import {
  VOICE_PRACTICE_CHECKS,
  createFlagEvaluator,
  createInMemoryFlagStore,
  freshChecksGuard,
  rolloutBucket,
  withFlagGuards,
} from './flags.js';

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

  it('keeps the combined enrichment route off unless set (T-713)', () => {
    expect(loadConfig(base).ENRICH_COMBINED_ROUTE).toBe(false);
    expect(loadConfig({ ...base, ENRICH_COMBINED_ROUTE: 'true' }).ENRICH_COMBINED_ROUTE).toBe(true);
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

describe('flag guards (T-602 AC 5)', () => {
  const store = createInMemoryFlagStore([{ key: 'voice_practice', defaultValue: true }]);
  const inner = createFlagEvaluator(store);
  const t0 = new Date('2026-12-19T12:00:00Z');
  const at = (hoursAgo: number) => new Date(t0.getTime() - hoursAgo * 3_600_000);
  const checks = (m: Record<string, { ok: boolean; checkedAt: Date } | null>) =>
    freshChecksGuard(
      (n) => Promise.resolve(m[n] ?? null),
      VOICE_PRACTICE_CHECKS,
      () => t0,
    );
  const on = (m: Parameters<typeof checks>[0]) =>
    withFlagGuards(inner, { voice_practice: checks(m) }).isEnabled('voice_practice', 'u');

  it('is on only when both checks are ok and fresh', async () => {
    expect(
      await on({
        aws_ai_opt_out: { ok: true, checkedAt: at(35) },
        audio_sweep: { ok: true, checkedAt: at(0.5) },
      }),
    ).toBe(true);
  });
  it('is off when a check is missing, failed or stale', async () => {
    const good = { ok: true, checkedAt: at(1) };
    expect(await on({ aws_ai_opt_out: good })).toBe(false);
    expect(await on({ aws_ai_opt_out: { ok: false, checkedAt: at(1) }, audio_sweep: good })).toBe(
      false,
    );
    expect(await on({ aws_ai_opt_out: { ok: true, checkedAt: at(37) }, audio_sweep: good })).toBe(
      false,
    );
    expect(await on({ aws_ai_opt_out: good, audio_sweep: { ok: true, checkedAt: at(1.5) } })).toBe(
      false,
    );
  });
  it('is off when the guard throws, and leaves other flags alone', async () => {
    const boom = withFlagGuards(inner, {
      voice_practice: () => Promise.reject(new Error('db down')),
    });
    expect(await boom.isEnabled('voice_practice', 'u')).toBe(false);
    const other = createFlagEvaluator(
      createInMemoryFlagStore([{ key: 'other', defaultValue: true }]),
    );
    expect(
      await withFlagGuards(other, { voice_practice: () => Promise.resolve(false) }).isEnabled(
        'other',
        'u',
      ),
    ).toBe(true);
  });
});
