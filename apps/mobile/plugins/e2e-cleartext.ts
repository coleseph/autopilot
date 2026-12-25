/**
 * The e2e variant's one cleartext allowance (T-908 part 3, merge condition from #633/#639): the
 * debug APK talks plain http to the fake API on the host machine, through the Android emulator's
 * alias 10.0.2.2 (and `localhost`), and to nothing else. Every other host stays https-only, and
 * only the e2e variant gets this plugin, so prod, staging and dev builds keep the global
 * `usesCleartextTraffic: false` with no network security config at all.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withAndroidManifest, withDangerousMod, type ConfigPlugin } from 'expo/config-plugins';

export const E2E_CLEARTEXT_DOMAINS = ['10.0.2.2', 'localhost'] as const;
export const NETWORK_CONFIG_NAME = 'network_security_config';

export function networkSecurityConfigXml(): string {
  const domains = E2E_CLEARTEXT_DOMAINS.map(
    (d) => `    <domain includeSubdomains="false">${d}</domain>`,
  ).join('\n');
  return `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config cleartextTrafficPermitted="false" />
  <domain-config cleartextTrafficPermitted="true">
${domains}
  </domain-config>
</network-security-config>
`;
}

export const withE2eCleartext: ConfigPlugin = (config) => {
  const withManifest = withAndroidManifest(config, (c) => {
    const app = c.modResults.manifest.application?.[0];
    if (app) app.$['android:networkSecurityConfig'] = `@xml/${NETWORK_CONFIG_NAME}`;
    return c;
  });
  return withDangerousMod(withManifest, [
    'android',
    (c) => {
      const dir = join(c.modRequest.platformProjectRoot, 'app/src/main/res/xml');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${NETWORK_CONFIG_NAME}.xml`), networkSecurityConfigXml());
      return c;
    },
  ]);
};
