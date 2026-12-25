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
  NSC_RESOURCE,
  networkSecurityConfigXml,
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

async function introspect(variant: 'dev' | 'staging' | 'prod'): Promise<Introspected> {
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
        API_ORIGIN: 'https://api.example.test',
        WEB_ORIGIN: 'https://app.example.test',
        EXPO_OFFLINE: '1',
        EXPO_NO_TELEMETRY: '1',
      },
    },
  );
  return JSON.parse(stdout) as Introspected;
}

const resolved = Promise.all([introspect('dev'), introspect('staging'), introspect('prod')]);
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
