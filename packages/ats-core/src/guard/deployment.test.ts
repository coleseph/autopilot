import { describe, expect, it } from 'vitest';
import {
  currentDeployment,
  readBuildTarget,
  resolveDeployment,
  TEST_MARKERS,
} from './deployment.js';

const PROD_ENV = { AUTOPILOT_ENV: 'prod' };

describe('resolveDeployment', () => {
  it('is prod only when build target, AUTOPILOT_ENV and no test markers all agree', () => {
    expect(resolveDeployment({ buildTarget: 'prod', env: PROD_ENV })).toEqual({
      env: 'prod',
      isProd: true,
      reasons: [],
    });
  });

  it('cannot be switched to prod by environment variables alone (dev build)', () => {
    const env = {
      AUTOPILOT_ENV: 'prod',
      NODE_ENV: 'production',
      ENV: 'prod',
      SUBMIT_GUARD: 'off',
      DISABLE_SUBMIT_GUARD: '1',
      AUTOPILOT_BUILD_TARGET: 'prod',
      __AUTOPILOT_BUILD_TARGET__: 'prod',
    };
    const d = resolveDeployment({ buildTarget: 'dev', env });
    expect(d.isProd).toBe(false);
    expect(d.env).toBe('dev');
  });

  it.each(TEST_MARKERS)(
    'any test/CI marker (%s) forces non-prod even on a prod build',
    (marker) => {
      const d = resolveDeployment({ buildTarget: 'prod', env: { ...PROD_ENV, [marker]: 'true' } });
      expect(d.isProd).toBe(false);
      expect(d.reasons.join(' ')).toContain(marker);
    },
  );

  it.each(['', '0', 'false'])('ignores a marker set to %j', (value) => {
    expect(resolveDeployment({ buildTarget: 'prod', env: { ...PROD_ENV, CI: value } }).isProd).toBe(
      true,
    );
  });

  it.each([
    [undefined, 'dev'],
    ['staging', 'staging'],
    ['STAGING', 'staging'],
    ['test', 'test'],
    ['production', 'dev'],
  ])('maps AUTOPILOT_ENV=%s to %s on a prod build', (raw, env) => {
    const d = resolveDeployment({ buildTarget: 'prod', env: { AUTOPILOT_ENV: raw } });
    expect(d).toMatchObject({ env, isProd: false });
  });

  it('reads dev as the build target when no bundler define exists', () => {
    expect(readBuildTarget()).toBe('dev');
  });

  it('the current test process is never prod', () => {
    expect(currentDeployment({ ...process.env, AUTOPILOT_ENV: 'prod' }).isProd).toBe(false);
  });
});
