import { describe, expect, it } from 'vitest';
import { extensionVersionAtLeast, parseExtensionVersion } from './extension-version';

describe('extension version (T-510 CO-8)', () => {
  it('compares dotted versions numerically, padding missing parts', () => {
    expect(extensionVersionAtLeast('1.2.10', '1.2.9')).toBe(true);
    expect(extensionVersionAtLeast('1.2', '1.2.0.0')).toBe(true);
    expect(extensionVersionAtLeast('1.2.0', '1.2.1')).toBe(false);
    expect(extensionVersionAtLeast('2', '1.99.99')).toBe(true);
    expect(extensionVersionAtLeast('0.9', '1')).toBe(false);
  });
  it('treats a missing or malformed version as too old', () => {
    for (const v of [undefined, '', 'v1.2', '1..2', '01.2', '1.2.3.4.5', '70000', '1.2-beta'])
      expect(extensionVersionAtLeast(v, '0.1'), String(v)).toBe(false);
  });
  it('refuses an invalid minimum', () => {
    expect(() => extensionVersionAtLeast('1', 'latest')).toThrow('invalid minimum');
    expect(parseExtensionVersion('65535.0')).toEqual([65535, 0, 0, 0]);
  });
});
