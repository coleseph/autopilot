/** T-939 D13: the store build installs only the committed native dependency locks. */
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const repo = resolve(import.meta.dirname, '../..');
const read = (p: string): string => readFileSync(join(repo, p), 'utf8');
let dir = '';
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

/** A copy of the script in a scratch repo, with the given committed locks. */
function scratch(locks: Readonly<Record<string, string>>): string {
  dir = mkdtempSync(join(tmpdir(), 'native-locks-'));
  mkdirSync(join(dir, 'tools/ci'), { recursive: true });
  mkdirSync(join(dir, 'apps/mobile/native'), { recursive: true });
  copyFileSync(join(repo, 'tools/ci/mobile-native-locks.sh'), join(dir, 'tools/ci/locks.sh'));
  for (const [name, text] of Object.entries(locks)) {
    writeFileSync(join(dir, 'apps/mobile/native', name), text);
  }
  mkdirSync(join(dir, 'gen/ios'), { recursive: true });
  mkdirSync(join(dir, 'gen/android/gradle'), { recursive: true });
  return dir;
}
const run = (...args: string[]) => {
  const r = spawnSync('bash', [join(dir, 'tools/ci/locks.sh'), ...args], {
    cwd: dir,
    encoding: 'utf8',
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
};

describe('native locks script (T-939 D13)', () => {
  it('copies each committed lock into the generated project', () => {
    scratch({ 'Podfile.lock': 'PODS: a\n', 'verification-metadata.xml': '<x/>\n' });
    expect(run('apply', 'ios', 'gen/ios').code).toBe(0);
    expect(run('apply', 'android', 'gen/android').code).toBe(0);
    expect(readFileSync(join(dir, 'gen/ios/Podfile.lock'), 'utf8')).toBe('PODS: a\n');
    expect(readFileSync(join(dir, 'gen/android/gradle/verification-metadata.xml'), 'utf8')).toBe(
      '<x/>\n',
    );
  });

  it('refuses to build with a lock missing or empty, or with no generated project', () => {
    scratch({ 'Podfile.lock': '' });
    expect(run('apply', 'ios', 'gen/ios').code).toBe(1);
    expect(run('apply', 'android', 'gen/android').err).toContain(
      'verification-metadata.xml is missing',
    );
    scratch({ 'Podfile.lock': 'PODS: a\n' });
    expect(run('apply', 'ios', 'gen/nothing').code).toBe(1);
    expect(run('apply', 'tvos', 'gen/ios').code).toBe(1);
    expect(run('remove', 'ios', 'gen/ios').code).toBe(1);
  });

  it('collects a fresh lock and says whether it drifted from the committed one', () => {
    scratch({ 'Podfile.lock': 'PODS: a\n' });
    writeFileSync(join(dir, 'gen/ios/Podfile.lock'), 'PODS: a\n');
    expect(run('collect', 'ios', 'gen/ios', 'out').out.trim()).toBe('drift=false');
    writeFileSync(join(dir, 'gen/ios/Podfile.lock'), 'PODS: b\n');
    expect(run('collect', 'ios', 'gen/ios', 'out').out.trim()).toBe('drift=true');
    expect(readFileSync(join(dir, 'out/Podfile.lock'), 'utf8')).toBe('PODS: b\n');
    // Nothing committed yet is drift too, and a build that wrote no lock fails.
    expect(run('collect', 'android', 'gen/android', 'out').code).toBe(1);
    writeFileSync(join(dir, 'gen/android/gradle/verification-metadata.xml'), '<x/>');
    expect(run('collect', 'android', 'gen/android', 'out').out.trim()).toBe('drift=true');
  });
});

describe('the store build uses the locks (T-939 D13)', () => {
  const build = read('.github/workflows/mobile-build.yml');
  it('applies the Gradle lock after prebuild and before the bundle', () => {
    const prebuild = build.indexOf('expo prebuild --platform android');
    const apply = build.indexOf('mobile-native-locks.sh apply android apps/mobile/android');
    const bundle = build.indexOf('./gradlew bundleRelease');
    expect(prebuild).toBeGreaterThan(-1);
    expect(apply).toBeGreaterThan(prebuild);
    expect(bundle).toBeGreaterThan(apply);
  });
  it('installs pods only from the committed lock', () => {
    expect(build).toContain('mobile-native-locks.sh apply ios ios');
    expect(build).toContain('(cd ios && pod install --deployment)');
    expect(build).not.toMatch(/pod install\)/u);
  });
  it('makes fresh locks in a workflow with no secret, no environment and no write access', () => {
    const wf = read('.github/workflows/mobile-native-locks.yml');
    expect(wf).toMatch(/^permissions: \{\}$/mu);
    expect(wf).not.toMatch(/secrets\.|environment:|: write/u);
    expect(wf).not.toMatch(/pull_request_target|workflow_run/u);
    expect(wf).toContain('--write-verification-metadata sha256 bundleRelease');
    expect(wf.match(/persist-credentials: false/gu)).toHaveLength(2);
  });
});
