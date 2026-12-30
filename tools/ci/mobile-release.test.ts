/**
 * T-939: the store build and release workflows. They hold the release path, so these checks pin
 * the rules the design depends on: who can start a release, which jobs can see a token or a
 * secret, that the build stays unsigned, and that a store build never takes over-the-air updates.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const root = (p: string): string => fileURLToPath(new URL(`../../${p}`, import.meta.url));
const read = (p: string): string => readFileSync(root(p), 'utf8');
const build = read('.github/workflows/mobile-build.yml');
const release = read('.github/workflows/mobile-release.yml');
const ci = read('.github/workflows/ci.yml');
const promote = read('.github/workflows/mobile-promote.yml');
const slow = read('.github/workflows/slow.yml');

/** The jobs of a workflow, as name -> body text (2-space job keys under `jobs:`). */
const jobs = (text: string): Map<string, string> => {
  const body = text.slice(text.indexOf('\njobs:\n') + 7);
  const out = new Map<string, string>();
  const heads = [...body.matchAll(/^ {2}([a-z0-9-]+):\s*$/gmu)];
  heads.forEach((m, i) => {
    const end = i + 1 < heads.length ? heads[i + 1]?.index : body.length;
    out.set(m[1] as string, body.slice(m.index, end));
  });
  return out;
};
const triggers = (text: string): string =>
  text.slice(text.indexOf('\non:\n'), text.indexOf('\npermissions:'));

const tmp = mkdtempSync(join(tmpdir(), 'mobile-release-'));
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('who can start a release (T-939, AC 1)', () => {
  it('starts a release only from a mobile-v tag push; nothing a pull request controls can', () => {
    for (const t of [triggers(build), triggers(release), triggers(promote)]) {
      expect(t).not.toMatch(/pull_request|workflow_run|issue_comment|repository_dispatch/u);
    }
    expect(triggers(release)).toMatch(
      /\n {2}push:\n {4}tags: \['mobile-v\*'\]\n {2}workflow_dispatch:/u,
    );
    expect(triggers(release)).not.toMatch(/branches/u);
    expect(triggers(build)).toMatch(/^\non:\n {2}workflow_call:\n/u);
    expect(release).toContain("release: ${{ github.event_name == 'push' }}");
  });

  it('refuses release: true from any event but a tag push, then verifies the tag', () => {
    const verify = jobs(build).get('verify') ?? '';
    expect(verify).toContain(
      'if [ "$EVENT" != "push" ] || [[ "$REF" != refs/tags/mobile-v* ]]; then',
    );
    expect(verify).toContain('bash tools/ci/mobile-release-verify.sh "$TAG" "$SHA"');
    expect(verify).toContain('bash tools/ci/mobile-release-verify.sh --dry-run');
    // A missing environment would be created unprotected on first use, so verify refuses first.
    expect(verify).toContain('bash tools/ci/mobile-env-check.sh mobile-release');
    expect(verify.indexOf('release-env.ts "$TAG"')).toBeLessThan(
      verify.indexOf('git fetch --force'),
    );
    expect(verify).toContain('git fetch --force --no-tags origin "refs/tags/$TAG:refs/tags/$TAG"');
  });

  it('runs the dry run from slow.yml on every mobile change, under slow-ok, never as a release (T-939, AC 4)', () => {
    // slow.yml is what ci runs on main and the merge train, and the queue runs before a PR lands.
    expect(ci).toContain('uses: ./.github/workflows/slow.yml');
    const caller = jobs(slow).get('mobile-release') ?? '';
    expect(caller).toContain('uses: ./.github/workflows/mobile-build.yml');
    expect(caller).toContain("if: ${{ needs.mobile-changes.outputs.mobile == 'true' }}");
    expect(caller).toMatch(/release: false\n/u);
    const changed = spawnSync(
      'bash',
      [
        '-c',
        `printf '%s\\n' .github/workflows/mobile-build.yml .github/workflows/mobile-release.yml | grep -cE "$(sed -n 's/.*grep -qE .\\(.*\\)'"'"'; then/\\1/p' tools/ci/mobile-changed.sh)"`,
      ],
      { cwd: root(''), encoding: 'utf8' },
    );
    expect(changed.stdout.trim()).toBe('2');
  });
});

describe('tokens, secrets and fork reach (T-939, AC 3)', () => {
  it('grants nothing by default and checks out without keeping the token', () => {
    for (const text of [build, release, promote]) {
      expect(text).toMatch(/\npermissions: \{\}\n/u);
      const checkouts =
        text.match(
          /uses: actions\/checkout@[^\n]*\n {8}with:\n {10}persist-credentials: false/gu,
        ) ?? [];
      expect(checkouts.length).toBe((text.match(/uses: actions\/checkout@/gu) ?? []).length);
    }
  });

  it('reads no secret anywhere in the build half; only environment jobs ever may', () => {
    expect(build).not.toMatch(/secrets\./u);
    expect(build).not.toMatch(/\n {4}environment:/u);
    for (const [name, body] of jobs(release)) {
      if (!/\n {4}environment:/u.test(body)) expect(body, name).not.toMatch(/secrets\./u);
    }
  });

  it('gives the OIDC token only to attest and the environment-gated sign jobs, never to a build', () => {
    const allowed = new Set(['attest', 'sign-upload-android', 'sign-upload-ios', 'upload-symbols']);
    for (const [name, body] of [...jobs(build), ...jobs(release)]) {
      if (allowed.has(name)) continue;
      expect(body, name).not.toMatch(/id-token: write|attestations: write/u);
    }
    const attest = jobs(release).get('attest') ?? '';
    expect(attest).toContain("if: ${{ github.event_name == 'push' }}");
    expect(attest).not.toMatch(/actions\/checkout|pnpm|\.\/\.github\/actions/u);
  });

  it('signs only in the mobile-release environment, after proving the bytes are the attested build (T-939 D5)', () => {
    for (const name of ['sign-upload-android', 'sign-upload-ios']) {
      const body = jobs(release).get(name) ?? '';
      expect(body, name).toMatch(/\n {4}environment: mobile-release\n/u);
      expect(body, name).toMatch(/\n {4}needs: \[build, attest\]\n/u);
      expect(body, name).toContain("if: ${{ github.event_name == 'push' }}");
      // No project install or build runs where the keys are.
      const code = body.replace(/^\s*#.*$/gmu, '');
      expect(code, name).not.toMatch(
        /pnpm|npm |npx|\.\/\.github\/actions|gradlew|pod install|\bexpo\b/u,
      );
      const verify = body.indexOf('gh attestation verify');
      expect(verify, name).toBeGreaterThan(0);
      expect(body, name).toContain(
        '--signer-workflow "$REPO/.github/workflows/mobile-release.yml"',
      );
      expect(body, name).toContain('--source-ref "refs/tags/$TAG"');
      // Every secret is read after the attestation check, and only into a step's env.
      for (const m of body.matchAll(/secrets\.[A-Z0-9_]+/gu)) {
        expect(m.index, `${name} ${m[0]}`).toBeGreaterThan(verify);
        const line = body.slice(body.lastIndexOf('\n', m.index) + 1, body.indexOf('\n', m.index));
        expect(line, `${name} ${m[0]}`).toMatch(
          /^ {10}[A-Z0-9_]+: \$\{\{ secrets\.[A-Z0-9_]+ \}\}$/u,
        );
      }
      expect(body, name).toMatch(
        /if: \$\{\{ always\(\) \}\}\n {8}run: [\s\S]{0,200}(rm -f|security delete-keychain)/u,
      );
    }
    const android = jobs(release).get('sign-upload-android') ?? '';
    expect(android).toContain('sparse-checkout: tools/mobile-release');
    expect(android).toContain('[ "$fp" = "$UPLOAD_CERT_SHA256" ]');
    expect(android).toContain('jarsigner -verify -strict -keystore "$ks"');
    expect(android).toMatch(/uses: google-github-actions\/auth@[0-9a-f]{40}/u);
    expect(android).not.toMatch(/credentials_json/u);
    const ios = jobs(release).get('sign-upload-ios') ?? '';
    expect(ios).not.toMatch(/actions\/checkout/u);
    expect(ios).toContain('codesign --verify --deep --strict');
  });

  it('records the signed hashes in a GitHub release from a job with no environment and no secret', () => {
    const record = jobs(release).get('record') ?? '';
    expect(record).toContain('needs: [build, sign-upload-android, sign-upload-ios]');
    expect(record).not.toMatch(/environment:|secrets\.|id-token/u);
    expect(record).toContain('gh release create "$TAG" --repo "$REPO" --verify-tag');
  });

  it('pins every action by commit', () => {
    for (const text of [build, release, promote]) {
      for (const m of text.matchAll(/uses: ([^\s]+)/gu)) {
        const ref = m[1] as string;
        if (ref.startsWith('./')) continue;
        expect(ref).toMatch(/@[0-9a-f]{40}$/u);
      }
    }
  });
});

describe('the build stays unsigned until the sign job (T-939, AC 1)', () => {
  const script = root('tools/ci/mobile-unsigned-release.py');
  const fixture = readFileSync(root('tools/ci/fixtures/mobile/app.build.gradle'), 'utf8');
  const unsign = (text: string): { status: number | null; out: string } => {
    const f = join(tmp, `build-${Math.random().toString(36).slice(2)}.gradle`);
    writeFileSync(f, text);
    const r = spawnSync('python3', ['-I', script, f], { encoding: 'utf8' });
    return { status: r.status, out: readFileSync(f, 'utf8') };
  };

  it('removes the debug signing line from the release build type only', () => {
    const r = unsign(fixture);
    expect(r.status).toBe(0);
    const releaseBlock = /release \{[\s\S]*?\n {8}\}/u.exec(r.out)?.[0] ?? '';
    expect(releaseBlock).not.toMatch(/signingConfig\s/u);
    expect(/debug \{[\s\S]*?\}/u.exec(r.out)?.[0]).toContain('signingConfig signingConfigs.debug');
  });

  it('fails when the template changed, so a signed build cannot slip through', () => {
    expect(unsign(unsign(fixture).out).status).toBe(1);
    expect(
      unsign(
        fixture.replace(
          /release \{/u,
          'release {\n            signingConfig signingConfigs.release',
        ),
      ).status,
    ).toBe(1);
    expect(unsign(fixture.replace(/\n {8}release \{[\s\S]*?\n {8}\}/u, '')).status).toBe(1);
  });

  it('runs the script before the bundle and checks the bundle is unsigned afterwards', () => {
    const android = jobs(build).get('build-android') ?? '';
    const unsignAt = android.indexOf('mobile-unsigned-release.py');
    expect(unsignAt).toBeGreaterThan(0);
    expect(android.indexOf('./gradlew bundleRelease')).toBeGreaterThan(unsignAt);
    expect(android).toContain('if jarsigner -verify "$aab" | grep -q \'jar verified\'; then');
    expect(android).toContain('test -z "$(git status --porcelain)"');
    const ios = jobs(build).get('build-ios') ?? '';
    expect(ios).toContain('CODE_SIGNING_ALLOWED=NO');
    expect(ios).toContain('if codesign -dv "$app" 2>/dev/null; then');
    expect(ios).toContain('[ "$(get MinimumOSVersion)" = "17.4" ]');
  });

  it('dry-run signs only with a key made in the job and verifies the signature (T-939, AC 4)', () => {
    const dry = jobs(build).get('sign-dry-android') ?? '';
    expect(dry).toContain("if: ${{ needs.verify.outputs.release != 'true' }}");
    expect(dry).toContain('keytool -genkeypair');
    expect(dry).toContain(
      'jarsigner -verify -strict -keystore upload.jks -storepass "$pass" signed.aab',
    );
    expect(dry).toContain('verify --print-certs');
    expect(dry).not.toMatch(/upload-artifact|vars\.|secrets\./u);
  });
});

describe('no over-the-air updates in a store build (T-939 D12, MD-07)', () => {
  const script = root('tools/ci/mobile-no-ota.sh');
  const manifest = readFileSync(root('tools/ci/fixtures/mobile/AndroidManifest.xml'), 'utf8');
  const check = (files: Record<string, string>): number | null => {
    const dir = mkdtempSync(join(tmp, 'native-'));
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(join(dir, name, '..'), { recursive: true });
      writeFileSync(join(dir, name), text);
    }
    return spawnSync('bash', [script, dir], { stdio: 'ignore' }).status;
  };

  it('passes the manifest prebuild writes today', () => {
    expect(check({ 'app/src/main/AndroidManifest.xml': manifest })).toBe(0);
  });

  it('fails when expo-updates is on or an update URL is set', () => {
    const on = manifest.replace(
      'expo.modules.updates.ENABLED" android:value="false"',
      'expo.modules.updates.ENABLED" android:value="true"',
    );
    expect(on).not.toBe(manifest);
    expect(check({ 'app/src/main/AndroidManifest.xml': on })).toBe(1);
    const url = manifest.replace(
      '</application>',
      '<meta-data android:name="expo.modules.updates.EXPO_UPDATE_URL" android:value="https://u.example"/></application>',
    );
    expect(check({ 'app/src/main/AndroidManifest.xml': url })).toBe(1);
    const plist = '<plist><dict>\n\t<key>EXUpdatesEnabled</key>\n\t<true/>\n</dict></plist>';
    expect(check({ 'App/Supporting/Expo.plist': plist })).toBe(1);
    expect(check({ 'App/Supporting/Expo.plist': plist.replace('<true/>', '<false/>') })).toBe(0);
  });

  it('runs on both generated projects', () => {
    expect(jobs(build).get('build-android')).toContain(
      'bash tools/ci/mobile-no-ota.sh apps/mobile/android',
    );
    expect(jobs(build).get('build-ios')).toContain(
      'bash tools/ci/mobile-no-ota.sh apps/mobile/ios',
    );
  });
});

describe('promotion moves the uploaded build and never uploads (T-939, AC 2)', () => {
  it('runs only by dispatch, on a mobile-v tag, after the same tag checks as a release', () => {
    expect(triggers(promote)).toMatch(/^\non:\n {2}workflow_dispatch:\n/u);
    const check = jobs(promote).get('check') ?? '';
    expect(check).toContain('[[ "$REF" == refs/tags/mobile-v* ]]');
    expect(check).toContain('bash tools/ci/mobile-release-verify.sh "$TAG" "$SHA"');
    expect(check).toContain('bash tools/ci/mobile-env-check.sh mobile-promote');
    expect(check).toContain('gh release download "$TAG"');
    expect(check).not.toMatch(/environment:|secrets\./u);
  });

  it('has no build and no upload anywhere, and each store step is gated by mobile-promote', () => {
    const code = promote.replace(/^\s*#.*$/gmu, '');
    expect(code).not.toMatch(
      /upload-artifact|gradlew|xcodebuild|altool|\/upload\/|play-upload|pnpm|npm |npx|\.\/\.github\/actions/u,
    );
    for (const name of ['promote-android', 'promote-ios']) {
      const body = jobs(promote).get(name) ?? '';
      expect(body, name).toMatch(/\n {4}environment: mobile-promote\n/u);
      expect(body, name).toMatch(/\n {4}needs: check\n/u);
      expect(body, name).toContain('sparse-checkout: tools/mobile-release');
      expect(body, name).toContain(
        'run: node --experimental-strip-types tools/mobile-release/promote.ts',
      );
      expect(body, name).toContain('APP_BUILD_NUMBER: ${{ needs.check.outputs.build }}');
    }
    expect(jobs(promote).get('promote-android')).toContain(
      'RECORDED_SHA256: ${{ needs.check.outputs.sha256 }}',
    );
    expect(jobs(promote).get('promote-ios')).not.toMatch(/id-token/u);
    for (const [name, body] of jobs(promote)) {
      if (!/\n {4}environment:/u.test(body))
        expect(body, name).not.toMatch(/secrets\.|id-token: write/u);
    }
  });
});

describe('symbols leave CI only as a 1-day artifact the build attests (T-936, T-939)', () => {
  it('bundles the Hermes maps, dSYM and R8 mapping apart from the store build', () => {
    const uploads =
      build.match(
        /name: symbols-(?:android|ios)-\$\{\{ env\.EXPO_PUBLIC_BUILD_ID \}\}\n(?: {10}.*\n)+/gu,
      ) ?? [];
    expect(uploads).toHaveLength(2);
    for (const u of uploads) expect(u).toContain('retention-days: 1\n');
    expect(build).not.toMatch(/cp "\$map" out\//u);
    expect(build).toContain('echo "EXPO_PUBLIC_BUILD_ID=${SHA:0:12}" >> "$GITHUB_ENV"');
  });
  it('attests the symbols bundles with the unsigned builds', () => {
    expect(release).toContain(
      "subject-path: 'unsigned/*/*.aab, unsigned/*/*.xcarchive.zip, symbols/*/*.tar.gz'",
    );
  });

  it('uploads them in their own job, per AWS account environment, on a tag push only', () => {
    const up = jobs(release).get('upload-symbols') ?? '';
    expect(up).toMatch(/\n {4}needs: \[build, attest\]\n/u);
    expect(up).toContain("if: ${{ github.event_name == 'push' }}");
    expect(up).toMatch(/\n {8}env: \[dev, prod\]\n/u);
    // The environment name is pinned: the role trust names exactly this one (infra/src/names.ts).
    expect(up).toMatch(/\n {4}environment: mobile-release-\$\{\{ matrix\.env \}\}\n/u);
    expect(up).toMatch(
      /\n {4}permissions:\n {6}contents: read\n {6}id-token: write\n {6}attestations: read\n {4}[a-z]/u,
    );
  });

  it('holds no secret and assumes only the symbols role, never the deploy role', () => {
    const up = jobs(release).get('upload-symbols') ?? '';
    expect(up).not.toMatch(/secrets\./u);
    expect(up).toMatch(/uses: aws-actions\/configure-aws-credentials@[0-9a-f]{40}/u);
    expect(up).toContain(
      'role-to-assume: arn:aws:iam::${{ vars.MOBILE_SYMBOLS_AWS_ACCOUNT }}:role/autopilot-${{ matrix.env }}-mobile-symbols',
    );
    expect(up).not.toMatch(/github-deploy|aws-access-key-id|aws-secret-access-key/u);
    // No project code runs where the role is: only the checks and the AWS CLI.
    const code = up.replace(/^\s*#.*$/gmu, '');
    expect(code).not.toMatch(/pnpm|npm |npx|\.\/\.github\/actions|gradlew|pod install|\bexpo\b/u);
    expect(up).toContain('sparse-checkout: tools/ci');
  });

  it('checks the environment and the attestation before the role, and puts only under symbols/<buildId>/', () => {
    const up = jobs(release).get('upload-symbols') ?? '';
    const env = up.indexOf('bash tools/ci/mobile-env-check.sh "mobile-release-$ENV_NAME"');
    const verify = up.indexOf('gh attestation verify');
    const stage = up.indexOf('bash tools/ci/mobile-symbols-stage.sh');
    const role = up.indexOf('configure-aws-credentials@');
    const put = up.indexOf('aws s3 cp');
    expect(env).toBeGreaterThan(0);
    expect(verify).toBeGreaterThan(env);
    expect(stage).toBeGreaterThan(verify);
    expect(role).toBeGreaterThan(stage);
    expect(put).toBeGreaterThan(role);
    expect(up).toContain('--signer-workflow "$REPO/.github/workflows/mobile-release.yml"');
    expect(up).toContain('--source-ref "refs/tags/$TAG"');
    expect(up).toContain('--deny-self-hosted-runners');
    expect(up).toContain(
      '"s3://autopilot-$ENV_NAME-mobile-symbols-$AWS_ACCOUNT/symbols/$BUILD_ID/"',
    );
    expect(up).toContain('egress-policy: block');
    // Both release environments are checked before anything is built.
    const verifyJob = jobs(build).get('verify') ?? '';
    for (const e of ['mobile-release-dev', 'mobile-release-prod'])
      expect(verifyJob).toContain(`bash tools/ci/mobile-env-check.sh ${e}`);
  });
});
