/** promote-images.sh run against stub aws, skopeo and base64 tools: no network, no credentials. */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('./promote-images.sh', import.meta.url));
const d = (c: string): string => `sha256:${c.repeat(64)}`;
const SRC = { api: d('a'), workers: d('b'), web: d('c'), admin: d('d'), clamav: d('e') };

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
  const env: Record<string, string> = {
    PATH: `${bin}:${process.env['PATH'] ?? ''}`,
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
  let calls: string[] = [];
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
    expect(fresh.calls.filter((c) => c.startsWith('skopeo copy'))).toHaveLength(5);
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
});
