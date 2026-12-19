import { describe, expect, it } from 'vitest';
import { SYSTEM_DEFAULTS } from './limits.js';
import { resolveAllSettings, resolveSetting, type ProfileSettings } from './setting.js';

const empty: ProfileSettings = {
  autonomy: null,
  dailyCap: null,
  weeklyCap: null,
  fitThreshold: null,
};

describe('resolveSetting', () => {
  it('profile wins, then user default, then system default', () => {
    expect(
      resolveSetting({ ...empty, autonomy: 'manual' }, { defaultAutonomy: 'auto' }, 'autonomy'),
    ).toBe('manual');
    expect(resolveSetting(empty, { defaultAutonomy: 'manual' }, 'autonomy')).toBe('manual');
    expect(resolveSetting(empty, { defaultAutonomy: null }, 'autonomy')).toBe('one_tap');
  });
  it('auto is never a system default', () => {
    expect(SYSTEM_DEFAULTS.autonomy).not.toBe('auto');
    expect(resolveAllSettings(empty, { defaultAutonomy: null }).autonomy).not.toBe('auto');
  });
  it('caps and threshold fall back to system defaults', () => {
    expect(resolveAllSettings(empty, { defaultAutonomy: null })).toEqual({ ...SYSTEM_DEFAULTS });
    expect(resolveSetting({ ...empty, dailyCap: 3 }, { defaultAutonomy: null }, 'dailyCap')).toBe(
      3,
    );
  });
});
