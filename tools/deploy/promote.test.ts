/** promote-images.sh run against stub aws, skopeo, gh and base64 tools: no network, no credentials. */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('./promote-images.sh', import.meta.url));
const d = (c: string): string => `sha256:${c.repeat(64)}`;
const SRC = {
  api: d('a'),
  workers: d('b'),
  web: d('c'),
  employer: d('7'),
  admin: d('d'),
  clamav: d('e'),
  runner: d('f'),
};

/** Stubs: describe-images returns $DEST_<REPO> if set, else the source digest once skopeo copy ran. */
function run(
  destDigests: Record<string, string>,
  extra: Record<string, string> = {},
): { code: number | null; out: string; err: string; calls: string[] } {
  const bin = mkdtempSync(join(tmpdir(), 'promote-'));
  const log = join(bin, 'calls.log');
  const stub = (name: string, body: string): void => {
    writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  stub(
    'aws',
    `echo "aws $*" >> "${log}"
case "$*" in
  *get-login-password*) echo pw ;;
  *get-authorization-token*) echo QVdTOnB3 ;;
  *describe-images*) repo=\${4#autopilot/}; var="DEST_$(echo "$repo" | tr a-z A-Z)"
    if [ -n "\${!var:-}" ]; then echo "\${!var}"; elif [ -e "${bin}/copied-$repo" ]; then jq -r ".$repo" <<<"$SRC_IMAGES"; else echo None; fi ;;
  *"image-scan-complete"*) ;;
  *describe-image-scan-findings*) echo '{"HIGH":2}' ;;
esac`,
  );
  stub(
    'skopeo',
    `echo "skopeo $*" >> "${log}"; cat > /dev/null || true
if [ "$1" = copy ]; then dest="\${@: -1}"; repo=\${dest##*autopilot/}; touch "${bin}/copied-\${repo%%:*}"; fi`,
  );
  // gh attestation verify: fails for the image named in GH_FAIL_IMAGE (a repo name), else succeeds.
  stub(
    'gh',
    `echo "gh $*" >> "${log}"
if [ -n "\${GH_FAIL_IMAGE:-}" ] && [[ "$*" == *"/autopilot/$GH_FAIL_IMAGE@"* ]]; then echo "no attestation" >&2; exit 1; fi`,
  );
  const env: Record<string, string> = {
    PATH: `${bin}:${process.env['PATH'] ?? ''}`,
    ATTEST_REPO: 'acme/autopilot',
    // Not GIT_SHA: a redeploy of an older commit runs on main's tip (CO-23).
    ATTEST_RUN_SHA: '1'.repeat(40),
    GH_TOKEN: 'test-token',
    SRC_ACCOUNT: '111111111111',
    SRC_IMAGES: JSON.stringify(SRC),
    REGISTRY: '333333333333.dkr.ecr.us-east-1.amazonaws.com',
    GIT_SHA: 'f'.repeat(40),
    AWS_REGION: 'us-east-1',
    ...Object.fromEntries(
      Object.entries(destDigests).map(([k, v]) => [`DEST_${k.toUpperCase()}`, v]),
    ),
    ...extra,
  };
  const r = spawnSync('bash', [script], { env, encoding: 'utf8' });
  let calls: string[];
  try {
    calls = readFileSync(log, 'utf8').split('\n').filter(Boolean);
  } catch {
    calls = [];
  }
  return { code: r.status, out: r.stdout, err: r.stderr, calls };
}

describe('promote-images.sh', () => {
  it('copies each image by digest and prints the same digests', () => {
    const r = run({});
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual(SRC);
  });

  it('does not copy again when the tag already holds the same digest', () => {
    const r = run(SRC);
    expect(r.code).toBe(0);
    expect(r.calls.some((c) => c.startsWith('skopeo copy'))).toBe(false);
    const fresh = run({});
    expect(fresh.calls.filter((c) => c.startsWith('skopeo copy'))).toHaveLength(7);
    expect(fresh.calls.join('\n')).toContain('--preserve-digests');
  });

  it('refuses a destination tag that holds a different digest', () => {
    const r = run({ ...SRC, web: d('9') });
    expect(r.code).toBe(1);
    expect(r.err).toContain('changed its digest');
  });

  it('refuses a source that is not a digest', () => {
    const r = run(SRC, { SRC_IMAGES: JSON.stringify({ ...SRC, api: 'latest' }) });
    expect(r.code).toBe(1);
    expect(r.err).toContain('must be a sha256 digest');
  });

  it('refuses a source account that is not twelve digits', () => {
    expect(run(SRC, { SRC_ACCOUNT: 'abc' }).code).toBe(1);
  });

  it('verifies the provenance of the six built images, before anything is copied (CO-23)', () => {
    const r = run({});
    expect(r.code).toBe(0);
    const verifies = r.calls.filter((c) => c.startsWith('gh attestation verify'));
    expect(verifies).toHaveLength(6);
    for (const repo of ['api', 'workers', 'web', 'employer', 'admin', 'runner']) {
      const call = verifies.find((c) =>
        c.includes(`/autopilot/${repo}@${SRC[repo as keyof typeof SRC]}`),
      );
      expect(call, repo).toBeDefined();
      expect(call).toContain('--repo acme/autopilot');
      expect(call).toContain('--signer-workflow acme/autopilot/.github/workflows/deploy.yml');
      expect(call).toContain('--source-ref refs/heads/main');
      expect(call).toContain(`--source-digest ${'1'.repeat(40)}`);
      expect(call).not.toContain(`--source-digest ${'f'.repeat(40)}`);
      expect(call).toContain('oci://111111111111.dkr.ecr.us-east-1.amazonaws.com/');
    }
    // clamav is a pinned mirror, not our build, so it has nothing to verify.
    expect(r.calls.some((c) => c.startsWith('gh') && c.includes('clamav'))).toBe(false);
    const lastVerify = r.calls.map((c, i) => (c.startsWith('gh ') ? i : -1)).filter((i) => i >= 0);
    const firstCopy = r.calls.findIndex((c) => c.startsWith('skopeo copy'));
    expect(Math.max(...lastVerify)).toBeLessThan(firstCopy);
  });

  it('fails closed when any image has no valid attestation: nothing is copied', () => {
    for (const bad of ['api', 'workers', 'web', 'employer', 'admin', 'runner']) {
      const r = run({}, { GH_FAIL_IMAGE: bad });
      expect(r.code, bad).toBe(1);
      expect(r.err).toContain(`refusing ${bad}`);
      expect(r.calls.some((c) => c.startsWith('skopeo copy'))).toBe(false);
    }
  });

  it('fails closed when the repository, the run sha or the token is not given', () => {
    expect(run({}, { ATTEST_REPO: '' }).code).toBe(1);
    expect(run({}, { GH_TOKEN: '' }).code).toBe(1);
    expect(run({}, { ATTEST_RUN_SHA: '' }).code).toBe(1);
  });

  it('never puts a password on a command line', () => {
    const r = run(SRC);
    const logins = r.calls.filter((c) => c.startsWith('skopeo login'));
    expect(logins).toHaveLength(2);
    for (const l of logins) expect(l).toContain('--password-stdin');
    expect(r.calls.join('\n')).not.toMatch(
      /--password(?!-stdin)|--creds|--src-creds|--dest-creds/u,
    );
  });
});

describe('promote-images.sh text', () => {
  const text = readFileSync(script, 'utf8');
  it('preserves digests, never tags latest, never forces', () => {
    expect(text).toContain('--preserve-digests');
    expect(text).toContain('set -euo pipefail');
    expect(text).not.toMatch(/:latest|--force/u);
  });

  it('verifies provenance before the first copy and shares one docker-format auth file', () => {
    expect(text.indexOf('gh attestation verify')).toBeGreaterThan(0);
    expect(text.indexOf('gh attestation verify')).toBeLessThan(text.indexOf('skopeo copy'));
    expect(text).toContain('--signer-workflow "$ATTEST_REPO/.github/workflows/deploy.yml"');
    expect(text).toContain('--source-ref refs/heads/main');
    expect(text).toContain('--source-digest "$ATTEST_RUN_SHA"');
    expect(text).not.toContain('--source-digest "$GIT_SHA"');
    expect(text).toContain('export DOCKER_CONFIG="$AUTH_DIR"');
    expect(text).toContain('command -v gh');
  });
});
