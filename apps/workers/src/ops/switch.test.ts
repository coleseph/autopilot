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
});
