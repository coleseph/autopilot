import { describe, expect, it } from 'vitest';
import { EXTENSION_VERSION_RE, isBelowMinimum, isMobilePlatform } from './errors';

describe('phone minimum version (T-914)', () => {
  it('T-914: is below only by the numeric order of the shared grammar', () => {
    expect(isBelowMinimum('1.4.2', '1.5.0')).toBe(true);
    expect(isBelowMinimum('1.10.0', '1.9.9')).toBe(false);
    expect(isBelowMinimum('1.5', '1.5.0')).toBe(false);
    expect(isBelowMinimum('1.5.0', '1.5.0.1')).toBe(true);
    expect(isBelowMinimum('1.4.2', null)).toBe(false);
  });

  it('T-914: a value the switch would not accept never locks the phone out', () => {
    for (const bad of ['soon', '1.x', '1.5.0-beta', '', '1..2', '123456.0.0']) {
      expect(EXTENSION_VERSION_RE.test(bad)).toBe(false);
      expect(isBelowMinimum('1.0.0', bad)).toBe(false);
      expect(isBelowMinimum(bad, '9.0.0')).toBe(false);
    }
  });

  it('T-914: knows the two platforms and nothing else', () => {
    expect(isMobilePlatform('ios')).toBe(true);
    expect(isMobilePlatform('android')).toBe(true);
    expect(isMobilePlatform('windows')).toBe(false);
    expect(isMobilePlatform(undefined)).toBe(false);
  });
});
