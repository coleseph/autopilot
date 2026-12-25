/** T-510 CO-8: the operator CLI accepts only known switches and a staff uuid. */
import { describe, expect, it } from 'vitest';
import { parseSwitchArgs } from './switch.js';

const STAFF = '0b6f2b4e-1c1d-4d2e-9a43-6f5c0e7b8a90';

describe('parseSwitchArgs', () => {
  it('parses on, off and status', () => {
    expect(parseSwitchArgs(['on', 'agents.kill.all', '--staff', STAFF])).toEqual({
      kind: 'set',
      key: 'agents.kill.all',
      on: true,
      staffId: STAFF,
    });
    expect(parseSwitchArgs(['off', 'auto.kill', '--staff', STAFF])).toMatchObject({ on: false });
    expect(parseSwitchArgs(['status'])).toEqual({ kind: 'status' });
  });

  it('refuses unknown switches, a missing or malformed staff id, and extra words', () => {
    expect(() => parseSwitchArgs(['on', 'agents.kill.everything', '--staff', STAFF])).toThrow(
      'unknown switch',
    );
    expect(() => parseSwitchArgs(['on', 'auto.kill'])).toThrow('usage');
    expect(() => parseSwitchArgs(['on', 'auto.kill', '--staff', 'bob'])).toThrow('--staff');
    expect(() => parseSwitchArgs(['toggle', 'auto.kill', '--staff', STAFF])).toThrow('usage');
    expect(() => parseSwitchArgs(['status', 'now'])).toThrow('usage');
  });

  it('parses min-version with a version or none, and refuses a malformed one (CO-8 part 2)', () => {
    expect(parseSwitchArgs(['min-version', '1.4.0', '--staff', STAFF])).toEqual({
      kind: 'min-version',
      version: '1.4.0',
      staffId: STAFF,
    });
    expect(parseSwitchArgs(['min-version', 'none', '--staff', STAFF])).toMatchObject({
      version: null,
    });
    expect(() => parseSwitchArgs(['min-version', '1.4.0-beta', '--staff', STAFF])).toThrow(
      'version',
    );
    expect(() => parseSwitchArgs(['min-version', '1.4.0'])).toThrow('usage');
    expect(() => parseSwitchArgs(['min-version', '1.4.0', '--staff', 'bob'])).toThrow('--staff');
  });

  it('T-914: parses mobile-min-version with a platform and a version or none', () => {
    expect(parseSwitchArgs(['mobile-min-version', 'ios', '2.1.0', '--staff', STAFF])).toEqual({
      kind: 'mobile-min-version',
      platform: 'ios',
      version: '2.1.0',
      staffId: STAFF,
    });
    expect(
      parseSwitchArgs(['mobile-min-version', 'android', 'none', '--staff', STAFF]),
    ).toMatchObject({ platform: 'android', version: null });
    expect(() =>
      parseSwitchArgs(['mobile-min-version', 'windows', '1.0.0', '--staff', STAFF]),
    ).toThrow('platform');
    expect(() =>
      parseSwitchArgs(['mobile-min-version', 'ios', '1.0.0-rc', '--staff', STAFF]),
    ).toThrow('version');
    expect(() => parseSwitchArgs(['mobile-min-version', 'ios', '1.0.0'])).toThrow('usage');
    expect(() => parseSwitchArgs(['mobile-min-version', 'ios', '1.0.0', '--staff', 'bob'])).toThrow(
      '--staff',
    );
  });
});
