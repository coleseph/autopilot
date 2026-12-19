/**
 * The release workflow's safety properties (T-408 §10, S4), read from the YAML as text: manual
 * dispatch from main only, store secrets only in the reviewed environment's job, provenance
 * attested and verified, and a staged (not immediate) publish.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const yml = readFileSync(
  new URL('../../../.github/workflows/extension-release.yml', import.meta.url),
  'utf8',
);
const [, build = '', attest = '', upload = ''] = yml.split(/^ {2}(?:build|attest|upload):$/m);

describe('extension release workflow (T-408 §10)', () => {
  it('runs on manual dispatch only, from main', () => {
    const on = yml.slice(yml.indexOf('\non:'), yml.indexOf('\npermissions:'));
    expect(on).toContain('workflow_dispatch:');
    expect(on).not.toMatch(/push:|pull_request|schedule:|workflow_run/);
    expect(build).toContain("if: github.ref == 'refs/heads/main'");
    expect(attest).toContain("if: github.ref == 'refs/heads/main'");
    expect(upload).toContain("if: github.ref == 'refs/heads/main'");
    expect(yml).toMatch(/^permissions: \{\}$/m);
  });

  it('only the upload job, in the reviewed environment, sees store secrets', () => {
    expect(build).not.toContain('secrets.');
    expect(upload).toContain('environment: extension-release');
    expect(upload).toContain('secrets.CWS_REFRESH_TOKEN');
    expect(upload).not.toContain('id-token: write');
  });

  it('builds prod, tests what it built, attests, and verifies before upload', () => {
    expect(build).toContain('--target prod');
    expect(build).toContain('vitest run --project unit apps/extension');
    // The OIDC token lives only in the attest job, which runs no project code.
    expect(build).not.toContain('id-token');
    expect(attest).toContain('actions/attest-build-provenance@');
    expect(attest).toContain('id-token: write');
    expect(attest).not.toMatch(/pnpm|checkout|run:/);
    expect(upload).toContain('gh attestation verify');
    expect(upload).toContain('--signer-workflow "$REPO/.github/workflows/extension-release.yml"');
    expect(upload).toContain('--source-ref refs/heads/main');
    expect(upload.indexOf('gh attestation verify')).toBeLessThan(upload.indexOf(':upload'));
  });

  it('fails closed on the upload state', () => {
    expect(upload).not.toContain('// "SUCCEEDED"');
    expect(upload).toContain('[ "$state" = "SUCCEEDED" ] || { echo');
  });

  it('stages the publish and blocks on warnings', () => {
    expect(upload).toContain('"publishType":"STAGED_PUBLISH"');
    expect(upload).toContain('"blockOnWarnings":true');
  });

  it('pins every action to a commit', () => {
    for (const m of yml.matchAll(/uses: ([^\s]+)/g)) {
      const ref = m[1] ?? '';
      if (ref.startsWith('./')) continue;
      expect(ref, ref).toMatch(/@[0-9a-f]{40}$/);
    }
  });
});
