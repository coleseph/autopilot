import {
  AppError,
  MOBILE_PLATFORM_HEADER as P,
  MOBILE_VERSION_HEADER as V,
} from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { createMobileVersionGate, type MobileMinVersions } from './mobile-version.js';

const h = (platform?: string, version?: string) => ({ [P]: platform, [V]: version });
const code = async (p: Promise<void>) => {
  try {
    await p;
    return 'ok';
  } catch (err) {
    return err instanceof AppError ? err.code : 'other';
  }
};
const NONE: MobileMinVersions = { ios: null, android: null };

describe('mobile version gate (T-914)', () => {
  it('T-914, AC 1: lets everything through while no minimum is set', async () => {
    const gate = createMobileVersionGate(() => Promise.resolve(NONE));
    expect(await code(gate.check(h()))).toBe('ok');
    expect(await code(gate.check(h('ios', '0.0.1')))).toBe('ok');
  });

  it('T-914, AC 1, 2: refuses a build below its platform minimum, a missing version and a malformed one', async () => {
    const gate = createMobileVersionGate(() => Promise.resolve({ ios: '1.4.0', android: null }));
    expect(await code(gate.check(h('ios', '1.3.9')))).toBe('upgrade_required');
    expect(await code(gate.check(h('ios', '1.4')))).toBe('ok'); // 1.4 == 1.4.0
    expect(await code(gate.check(h('ios', '1.10.0')))).toBe('ok'); // numeric, not lexical
    expect(await code(gate.check(h('ios')))).toBe('upgrade_required');
    expect(await code(gate.check(h('ios', '1.4.0-beta')))).toBe('upgrade_required');
    expect(await code(gate.check({ [P]: 'ios', [V]: ['1.3.0', '9.9.9'] }))).toBe(
      'upgrade_required',
    );
  });

  it('T-914, AC 1: the minimum is per platform', async () => {
    const gate = createMobileVersionGate(() => Promise.resolve({ ios: '2.0.0', android: '1.0.0' }));
    expect(await code(gate.check(h('android', '1.0.0')))).toBe('ok');
    expect(await code(gate.check(h('ios', '1.0.0')))).toBe('upgrade_required');
    const onlyIos = createMobileVersionGate(() => Promise.resolve({ ios: '2.0.0', android: null }));
    expect(await code(onlyIos.check(h('android', '0.1.0')))).toBe('ok');
  });

  it('T-914, AC 2: once a minimum is set, a call naming no known platform is refused', async () => {
    const gate = createMobileVersionGate(() => Promise.resolve({ ios: null, android: '1.0.0' }));
    expect(await code(gate.check(h(undefined, '9.9.9')))).toBe('upgrade_required');
    expect(await code(gate.check(h('windows', '9.9.9')))).toBe('upgrade_required');
    expect(await code(gate.check(h('ios', '0.0.1')))).toBe('ok'); // iOS has no minimum
  });

  it('T-914, AC 1: reads the minimums through a short cache', async () => {
    let t = 0;
    let mins: MobileMinVersions = NONE;
    let loads = 0;
    const gate = createMobileVersionGate(
      () => {
        loads += 1;
        return Promise.resolve(mins);
      },
      { ttlMs: 1000, now: () => t },
    );
    await gate.check(h('ios', '1.0.0'));
    mins = { ios: '2.0.0', android: null };
    expect(await code(gate.check(h('ios', '1.0.0')))).toBe('ok'); // still cached
    t = 1000;
    expect(await code(gate.check(h('ios', '1.0.0')))).toBe('upgrade_required');
    expect(loads).toBe(2);
  });

  it('T-914: fails closed with nothing known, and keeps the last minimum on a read error', async () => {
    let t = 0;
    const down = createMobileVersionGate(() => Promise.reject(new Error('db down')), {
      ttlMs: 0,
      now: () => t,
    });
    expect(await code(down.check(h('ios', '9.0.0')))).toBe('unavailable');

    let fail = false;
    const gate = createMobileVersionGate(
      () =>
        fail
          ? Promise.reject(new Error('db down'))
          : Promise.resolve({ ios: '2.0.0', android: null }),
      { ttlMs: 10, now: () => t },
    );
    expect(await code(gate.check(h('ios', '1.0.0')))).toBe('upgrade_required');
    fail = true;
    t = 100;
    expect(await code(gate.check(h('ios', '1.0.0')))).toBe('upgrade_required');
    expect(await code(gate.check(h('ios', '2.0.0')))).toBe('ok');
  });
});
