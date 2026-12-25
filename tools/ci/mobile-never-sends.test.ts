import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PackageJson } from './mobile-deps.ts';
import config from '../../apps/mobile/app.config.ts';
import {
  checkNoContactsPermission,
  checkSendDependencies,
  checkSources,
} from './mobile-never-sends.ts';

const SRC = 'apps/mobile/src';
const pkg = JSON.parse(readFileSync('apps/mobile/package.json', 'utf8')) as PackageJson;
const allow = JSON.parse(readFileSync('apps/mobile/deps-allowlist.json', 'utf8')) as Record<
  string,
  Record<string, string>
>;

/** Every non-test source file of the app, by path. */
function sources(dir: string, out: Record<string, string> = {}): Record<string, string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, e.name);
    if (e.isDirectory()) sources(path, out);
    else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) {
      out[path] = readFileSync(path, 'utf8');
    }
  }
  return out;
}

describe('the app never sends a message (T-930 AC 2)', () => {
  it('T-930 AC 2: no source file names a sending channel or a mail-composing API', () => {
    expect(checkSources(sources(SRC))).toEqual([]);
  });

  it('T-930 AC 2: no dependency can compose or send mail or SMS or read contacts', () => {
    expect(
      checkSendDependencies(pkg, {
        dependencies: allow.dependencies ?? {},
        devDependencies: allow.devDependencies ?? {},
      }),
    ).toEqual([]);
  });

  it('T-930 AC 2: fails on a planted sender, composer and mail dependency', () => {
    expect(checkSources({ 'a.ts': "channel === 'gmail_send'" })).toHaveLength(1);
    expect(checkSources({ 'a.ts': "import * as MailComposer from 'x'" })).toHaveLength(1);
    expect(checkSources({ 'a.ts': "channel === 'mailto'" })).toEqual([]);
    const planted = checkSendDependencies(
      { dependencies: { 'expo-mail-composer': '1', 'expo-contacts': '1', react: '1' } },
      { dependencies: { 'expo-sms': 'x' } },
    );
    expect(planted).toHaveLength(3);
  });
});

describe('the app never reads the phone contacts (T-930 AC 3)', () => {
  it('T-930 AC 3: neither the iOS nor the Android manifest asks for contacts', () => {
    expect(checkNoContactsPermission(config)).toEqual([]);
  });

  it('T-930 AC 3: fails on a planted contacts permission in either manifest or a plugin', () => {
    expect(
      checkNoContactsPermission({ ios: { infoPlist: { NSContactsUsageDescription: 'x' } } }),
    ).toHaveLength(1);
    expect(
      checkNoContactsPermission({ android: { permissions: ['android.permission.READ_CONTACTS'] } }),
    ).toHaveLength(1);
    expect(checkNoContactsPermission({ plugins: [['expo-contacts', {}]] })).toHaveLength(1);
    expect(checkNoContactsPermission({ android: { permissions: ['INTERNET'] } })).toEqual([]);
  });
});
