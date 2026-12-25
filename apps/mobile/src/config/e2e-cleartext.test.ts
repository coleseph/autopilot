/** T-908: only the e2e build may speak plain http, and only to 10.0.2.2 and localhost. */
import type { ExpoConfig } from 'expo/config';
import { networkSecurityConfigXml } from '../../plugins/with-device-privacy';

const PROD = {
  APP_VARIANT: 'prod',
  API_ORIGIN: 'https://api.example.test',
  WEB_ORIGIN: 'https://app.example.test',
  APP_VERSION: '1.4.2',
  APP_BUILD_NUMBER: '1040203',
};
const E2E = {
  APP_VARIANT: 'e2e',
  API_ORIGIN: 'http://10.0.2.2:4310',
  WEB_ORIGIN: 'http://10.0.2.2:4310',
};

function configFor(env: Record<string, string>): ExpoConfig {
  const saved = { ...process.env };
  Object.assign(process.env, env);
  try {
    let config: ExpoConfig | undefined;
    jest.isolateModules(() => {
      config = jest.requireActual<{ default: ExpoConfig }>('../../app.config').default;
    });
    if (config === undefined) throw new Error('app.config.ts exported nothing');
    return config;
  } finally {
    for (const k of Object.keys(process.env))
      if (!(k in saved)) Reflect.deleteProperty(process.env, k);
    Object.assign(process.env, saved);
  }
}

// The one network security config writer is the device-privacy plugin (T-911 R9); the variant it
// is given decides which hosts, if any, may use cleartext.
const PRIVACY_PLUGIN = './plugins/with-device-privacy/index.ts';
const privacyVariant = (c: ExpoConfig): string | undefined => {
  const entry = (c.plugins ?? []).find(
    (p): p is [string, { variant: string }] => Array.isArray(p) && p[0] === PRIVACY_PLUGIN,
  );
  return entry?.[1].variant;
};
const hasCleartextPlugin = (c: ExpoConfig): boolean => privacyVariant(c) === 'e2e';

describe('e2e cleartext allowance (T-908)', () => {
  it('permits cleartext for 10.0.2.2 and localhost and for nothing else', () => {
    const xml = networkSecurityConfigXml('e2e');
    expect(xml).toContain('<base-config cleartextTrafficPermitted="false">');
    expect(xml).toContain('<certificates src="system" />');
    const domains = [...xml.matchAll(/<domain [^>]*>([^<]+)<\/domain>/gu)].map((m) => m[1]);
    expect(domains).toEqual(['10.0.2.2', 'localhost']);
    expect(xml.match(/cleartextTrafficPermitted="true"/gu)).toHaveLength(1);
    expect(xml).not.toContain('includeSubdomains="true"');
  });

  it('is part of the e2e config only; prod, staging and dev keep no cleartext at all', () => {
    expect(hasCleartextPlugin(configFor(E2E))).toBe(true);
    for (const variant of ['prod', 'staging']) {
      const c = configFor({ ...PROD, APP_VARIANT: variant });
      expect(hasCleartextPlugin(c)).toBe(false);
      const props = (c.plugins ?? []).find(
        (p): p is [string, { android: Record<string, unknown> }] =>
          Array.isArray(p) && p[0] === 'expo-build-properties',
      );
      expect(props?.[1].android['usesCleartextTraffic']).toBe(false);
    }
    expect(hasCleartextPlugin(configFor({ APP_VARIANT: 'dev' }))).toBe(false);
    expect(privacyVariant(configFor({ ...PROD, APP_VARIANT: 'prod' }))).toBe('prod');
  });
});
