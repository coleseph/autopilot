import {
  buildNumberFor,
  MAX_BUILD_NUMBER,
  releaseFromEnv,
  releaseFromTag,
  UNRELEASED,
} from './release';
import { VariantConfigError } from './variants';

describe('store version and build number from the release tag (T-939 D3)', () => {
  it('turns a tag into the version and a build number that rises with version and retry', () => {
    expect(releaseFromTag('mobile-v1.4.2+3')).toEqual({ version: '1.4.2', buildNumber: 1_040_203 });
    expect(releaseFromTag('mobile-v0.1.0+1')).toEqual({ version: '0.1.0', buildNumber: 10_001 });
    // Every later version or retry gets a higher number, which both stores require.
    const order = [
      'mobile-v1.4.2+3',
      'mobile-v1.4.2+4',
      'mobile-v1.4.3+1',
      'mobile-v1.5.0+1',
      'mobile-v1.99.99+99',
      'mobile-v2.0.0+1',
    ].map((t) => releaseFromTag(t).buildNumber);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(new Set(order).size).toBe(order.length);
  });

  it('refuses anything that is not exactly a release tag', () => {
    for (const bad of [
      'main',
      'refs/heads/mobile-v1.4.2+3',
      'mobile-v1.4.2',
      'mobile-v1.4.2+0',
      'mobile-v1.4.2+100',
      'mobile-v1.04.2+1',
      'mobile-v01.4.2+1',
      'mobile-v1.100.0+1',
      'mobile-v1.4.2-rc.1+1',
      'mobile-v1.4.2+3 ',
      'v1.4.2+3',
      'extension-v1.4.2',
    ])
      expect(() => releaseFromTag(bad)).toThrow(VariantConfigError);
  });

  it('stays under the Play versionCode ceiling', () => {
    expect(buildNumberFor('999.99.99', 99)).toBeLessThanOrEqual(MAX_BUILD_NUMBER);
    expect(() => buildNumberFor('1.2.3', 0)).toThrow(VariantConfigError);
  });

  it('prod needs both values from the tag, and they must agree', () => {
    const ok = { APP_VERSION: '1.4.2', APP_BUILD_NUMBER: '1040203' };
    expect(releaseFromEnv('prod', ok)).toEqual({ version: '1.4.2', buildNumber: 1_040_203 });
    for (const bad of [
      {},
      { APP_VERSION: '1.4.2' },
      { APP_BUILD_NUMBER: '1040203' },
      // A number from another version, or the retry counter out of range.
      { APP_VERSION: '1.4.2', APP_BUILD_NUMBER: '1050001' },
      { APP_VERSION: '1.4.2', APP_BUILD_NUMBER: '1040200' },
      { APP_VERSION: '1.4.2', APP_BUILD_NUMBER: '1040300' },
      { APP_VERSION: '1.4.2', APP_BUILD_NUMBER: '1040203.0' },
      { APP_VERSION: 'v1.4.2', APP_BUILD_NUMBER: '1040203' },
    ])
      expect(() => releaseFromEnv('prod', bad)).toThrow(VariantConfigError);
  });

  it('a dev build has no store version; staging may have one', () => {
    expect(releaseFromEnv('dev', {})).toEqual(UNRELEASED);
    expect(() =>
      releaseFromEnv('dev', { APP_VERSION: '1.4.2', APP_BUILD_NUMBER: '1040203' }),
    ).toThrow(VariantConfigError);
    expect(releaseFromEnv('staging', {})).toEqual(UNRELEASED);
    expect(
      releaseFromEnv('staging', { APP_VERSION: '1.4.2', APP_BUILD_NUMBER: '1040201' }),
    ).toEqual({
      version: '1.4.2',
      buildNumber: 1_040_201,
    });
  });
});
