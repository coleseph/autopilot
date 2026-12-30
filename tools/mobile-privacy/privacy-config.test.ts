// T-911 AC 3 (release builds refuse cleartext) and R8 (no backup): resolves the Expo config of
// each variant with every plugin applied, as prebuild would, and reads the Android manifest and the
// iOS Info.plist it would write. `expo config --type introspect` runs the plugins without touching
// a native project, so this runs on any machine and in the unit job. The network security config
// file is written by a file-writing mod that introspection skips, so its text is checked directly.
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  DEV_CLEARTEXT_HOSTS,
  E2E_CLEARTEXT_HOSTS,
  NSC_RESOURCE,
  PROVIDER_PATHS_RESOURCE,
  applyEntitlements,
  networkSecurityConfigXml,
  providerPathsXml,
} from '../../apps/mobile/plugins/with-device-privacy/index.ts';

const MOBILE = fileURLToPath(new URL('../../apps/mobile/', import.meta.url));
const run = promisify(execFile);

interface Introspected {
  _internal: {
    modResults: {
      android: { manifest: { manifest: { application: { $: Record<string, string> }[] } } };
      ios: { infoPlist: Record<string, unknown> };
    };
  };
}

async function introspect(variant: 'dev' | 'staging' | 'prod' | 'e2e'): Promise<Introspected> {
  // The e2e build must point at the fake API on the host machine (T-908).
  const origin = variant === 'e2e' ? 'http://10.0.2.2:4310' : undefined;
  const { stdout } = await run(
    'pnpm',
    ['exec', 'expo', 'config', '--type', 'introspect', '--json'],
    {
      cwd: MOBILE,
      maxBuffer: 32 * 1024 * 1024,
      env: {
        PATH: process.env['PATH'] ?? '',
        HOME: process.env['HOME'] ?? '',
        APP_VARIANT: variant,
        API_ORIGIN: origin ?? 'https://api.example.test',
        WEB_ORIGIN: origin ?? 'https://app.example.test',
        // A prod build takes its version from the release tag (T-939).
        ...(variant === 'prod' ? { APP_VERSION: '1.4.2', APP_BUILD_NUMBER: '1040203' } : {}),
        EXPO_OFFLINE: '1',
        EXPO_NO_TELEMETRY: '1',
      },
    },
  );
  return JSON.parse(stdout) as Introspected;
}

const resolved = Promise.all([
  introspect('dev'),
  introspect('staging'),
  introspect('prod'),
  introspect('e2e'),
]);
const application = (c: Introspected) =>
  c._internal.modResults.android.manifest.manifest.application[0]?.$ ?? {};
const plist = (c: Introspected) => c._internal.modResults.ios.infoPlist;

describe('T-911 device privacy build config', () => {
  it(
    'release variants refuse cleartext and keep ATS at its defaults',
    { timeout: 120_000 },
    async () => {
      const [, staging, prod] = await resolved;
      for (const c of [staging, prod]) {
        expect(application(c)).toMatchObject({
          'android:usesCleartextTraffic': 'false',
          'android:networkSecurityConfig': `@xml/${NSC_RESOURCE}`,
        });
        // No NSAllowsArbitraryLoads, no exception domains, no local networking: the defaults.
        expect(plist(c)).not.toHaveProperty('NSAppTransportSecurity');
      }
    },
  );

  it('every variant turns backup and device transfer off', { timeout: 120_000 }, async () => {
    for (const c of await resolved) {
      const app = application(c);
      expect(app['android:allowBackup']).toBe('false');
      expect(app).not.toHaveProperty('android:fullBackupContent');
      expect(app).not.toHaveProperty('android:dataExtractionRules');
    }
  });

  it('dev may reach loopback only', { timeout: 120_000 }, async () => {
    const [dev] = await resolved;
    expect(application(dev)['android:usesCleartextTraffic']).toBe('false');
    expect(plist(dev)['NSAppTransportSecurity']).toEqual({ NSAllowsLocalNetworking: true });
    const xml = networkSecurityConfigXml('dev');
    const hosts = [...xml.matchAll(/<domain [^>]*>([^<]+)<\/domain>/gu)].map((m) => m[1]);
    expect(hosts).toEqual([...DEV_CLEARTEXT_HOSTS]);
  });

  it(
    'e2e may reach the fake API on the host only, over Android',
    { timeout: 120_000 },
    async () => {
      const [, , , e2e] = await resolved;
      expect(application(e2e)).toMatchObject({
        'android:usesCleartextTraffic': 'false',
        'android:networkSecurityConfig': `@xml/${NSC_RESOURCE}`,
      });
      expect(plist(e2e)).not.toHaveProperty('NSAppTransportSecurity');
      const xml = networkSecurityConfigXml('e2e');
      const hosts = [...xml.matchAll(/<domain [^>]*>([^<]+)<\/domain>/gu)].map((m) => m[1]);
      expect(hosts).toEqual([...E2E_CLEARTEXT_HOSTS]);
      expect(xml.match(/cleartextTrafficPermitted="true"/gu)).toHaveLength(1);
      expect(xml).not.toMatch(/includeSubdomains="true"|src="user"|debug-overrides/u);
    },
  );

  it('the release network security config trusts system CAs only, with no cleartext', () => {
    for (const variant of ['staging', 'prod'] as const) {
      const xml = networkSecurityConfigXml(variant);
      expect(xml).toContain('<base-config cleartextTrafficPermitted="false">');
      expect(xml).toContain('<certificates src="system" />');
      expect(xml).not.toMatch(
        /cleartextTrafficPermitted="true"|src="user"|debug-overrides|<domain/u,
      );
    }
  });
});

// R1 and R8's native half (part 2): the device-key module's app delegate subscriber. Introspection
// cannot see native start-up code, so this pins the registration and the two settings in source;
// the part 3 emulator and simulator flow checks their effect on a device.
describe('T-911 native start-up privacy settings', () => {
  const dir = `${MOBILE}modules/device-key/`;
  it('registers the app delegate subscriber with autolinking', () => {
    const config = JSON.parse(readFileSync(`${dir}expo-module.config.json`, 'utf8')) as {
      apple: { appDelegateSubscribers: string[] };
    };
    expect(config.apple.appDelegateSubscribers).toContain('DevicePrivacyAppDelegateSubscriber');
  });

  it('gives URLCache no disk and keeps Application Support out of backups', () => {
    const swift = readFileSync(`${dir}ios/DevicePrivacyAppDelegateSubscriber.swift`, 'utf8');
    expect(swift).toMatch(/class DevicePrivacyAppDelegateSubscriber: ExpoAppDelegateSubscriber/u);
    expect(swift).toMatch(/URLCache\.shared = URLCache\([^)]*diskCapacity: 0[,)]/u);
    expect(swift).toMatch(/\.applicationSupportDirectory/u);
    expect(swift).toMatch(/isExcludedFromBackup = true/u);
  });
});

// T-911 R1a (f, h): the short-lived user files. The entitlement and the provider paths are file
// mods, and the native half is source, so both are pinned here; the device run (T-937) checks
// their effect.
describe('T-911 R1a transient files, native settings', () => {
  const dir = `${MOBILE}modules/device-key/`;

  it('makes every app file unreadable while the phone is locked', () => {
    expect(applyEntitlements({})).toEqual({
      'com.apple.developer.default-data-protection': 'NSFileProtectionComplete',
    });
  });

  it("narrows expo-file-system's FileProvider to cache/transient alone", () => {
    expect(PROVIDER_PATHS_RESOURCE).toBe('file_system_provider_paths');
    const paths = [
      ...providerPathsXml().matchAll(/<([a-z-]+-path) name="[a-z]+" path="([^"]*)"/gu),
    ];
    expect(paths.map((m) => [m[1], m[2]])).toEqual([['cache-path', 'transient/']]);
  });

  it('registers the native module and refuses any URI outside the transient directory', () => {
    const config = JSON.parse(readFileSync(`${dir}expo-module.config.json`, 'utf8')) as {
      apple: { modules: string[]; appDelegateSubscribers: string[] };
      android: { modules: string[] };
    };
    expect(config.apple.modules).toContain('TransientFileModule');
    expect(config.apple.appDelegateSubscribers).toContain('TransientDirAppDelegateSubscriber');
    expect(config.android.modules).toContain('com.autopilotjobs.devicekey.TransientFileModule');
    const swift = readFileSync(`${dir}ios/TransientFileModule.swift`, 'utf8');
    expect(swift).toMatch(/FileProtectionType\.completeUnlessOpen/u);
    expect(swift).toMatch(/guard path\.hasPrefix\(dir \+ "\/"\)/u);
    const kotlin = readFileSync(
      `${dir}android/src/main/java/com/autopilotjobs/devicekey/TransientFileModule.kt`,
      'utf8',
    );
    expect(kotlin).toMatch(/if \(file\.parentFile != dir\) throw TransientFileException\(\)/u);
    expect(kotlin).toMatch(/revokeUriPermission\(/u);
    const sub = readFileSync(`${dir}ios/TransientDirAppDelegateSubscriber.swift`, 'utf8');
    expect(sub).toMatch(/isExcludedFromBackup = true/u);
  });
});
