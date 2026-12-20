import { AppError, EXTENSION_VERSION_HEADER } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { createExtensionVersionGate } from './extension-version.js';

const h = (v?: string) => ({ [EXTENSION_VERSION_HEADER]: v });
const code = async (p: Promise<void>) => {
  try {
    await p;
    return 'ok';
  } catch (err) {
    return err instanceof AppError ? err.code : 'other';
  }
};

describe('extension version gate (T-510 CO-8)', () => {
  it('lets everything through while no minimum is set', async () => {
    const gate = createExtensionVersionGate(() => Promise.resolve(null));
    expect(await code(gate.check(h()))).toBe('ok');
    expect(await code(gate.check(h('0.0.1')))).toBe('ok');
  });

  it('refuses a build below the minimum, a missing version and a malformed one', async () => {
    const gate = createExtensionVersionGate(() => Promise.resolve('1.4.0'));
    expect(await code(gate.check(h('1.3.9')))).toBe('upgrade_required');
    expect(await code(gate.check(h('1.4')))).toBe('ok'); // 1.4 == 1.4.0
    expect(await code(gate.check(h('1.4.0')))).toBe('ok');
    expect(await code(gate.check(h('1.10.0')))).toBe('ok'); // numeric, not lexical
    expect(await code(gate.check(h()))).toBe('upgrade_required');
    expect(await code(gate.check(h('1.4.0-beta')))).toBe('upgrade_required');
    expect(await code(gate.check({ [EXTENSION_VERSION_HEADER]: ['1.3.0', '9.9.9'] }))).toBe(
      'upgrade_required',
    );
  });

  it('reads the minimum through a short cache', async () => {
    let t = 0;
    let min: string | null = null;
    let loads = 0;
    const gate = createExtensionVersionGate(
      () => {
        loads += 1;
        return Promise.resolve(min);
      },
      { ttlMs: 1000, now: () => t },
    );
    await gate.check(h('1.0.0'));
    min = '2.0.0';
    expect(await code(gate.check(h('1.0.0')))).toBe('ok'); // still cached
    t = 1000;
    expect(await code(gate.check(h('1.0.0')))).toBe('upgrade_required');
    expect(loads).toBe(2);
  });

  it('keeps the last known minimum on a read error, and fails closed with none known', async () => {
    let t = 0;
    let fail = true;
    const gate = createExtensionVersionGate(
      () => (fail ? Promise.reject(new Error('db down')) : Promise.resolve('2.0.0')),
      { ttlMs: 1000, now: () => t },
    );
    expect(await code(gate.check(h('9.0.0')))).toBe('unavailable');
    fail = false;
    expect(await code(gate.check(h('1.0.0')))).toBe('upgrade_required');
    fail = true;
    t = 5000;
    expect(await code(gate.check(h('1.0.0')))).toBe('upgrade_required');
    expect(await code(gate.check(h('2.0.0')))).toBe('ok');
  });
});
