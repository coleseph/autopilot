/**
 * T-936 D7 / T-939: the upload-symbols job checks each downloaded symbols bundle before any put.
 * The bundles come from a 1-day artifact of a public repository, so the stage script accepts only
 * the two bundles of this build id, with matching hashes, plain files and directories under the
 * platform's own folder, and a main Hermes map.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const SCRIPT = resolve(import.meta.dirname, 'mobile-symbols-stage.sh');
const ID = '0123456789ab';
const tmp = mkdtempSync(join(tmpdir(), 'symbols-stage-'));
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

let n = 0;
/** A download folder as upload-artifact leaves it: symbols-<platform>-<id>/ with a tarball and its hash. */
function download(opts: {
  readonly id?: string;
  readonly skip?: 'android' | 'ios';
  readonly tamper?: 'android' | 'ios';
  readonly extra?: (platform: string, src: string) => void;
  readonly noMap?: 'android' | 'ios';
  readonly tarArgs?: (platform: string) => readonly string[];
}): string {
  n += 1;
  const base = join(tmp, `case-${String(n)}`);
  const into = join(base, 'in');
  for (const p of ['android', 'ios'] as const) {
    if (opts.skip === p) continue;
    const src = join(base, 'src');
    mkdirSync(join(src, p, 'js'), { recursive: true });
    if (opts.noMap !== p) writeFileSync(join(src, p, 'js', '0.map'), `{"version":3,"p":"${p}"}`);
    if (p === 'android') writeFileSync(join(src, p, 'mapping.txt'), 'a -> b\n');
    else {
      mkdirSync(join(src, p, 'dsym', 'Autopilot.app.dSYM', 'Contents'), { recursive: true });
      writeFileSync(
        join(src, p, 'dsym', 'Autopilot.app.dSYM', 'Contents', 'Info.plist'),
        '<plist/>',
      );
    }
    opts.extra?.(p, src);
    const dir = join(into, `symbols-${p}-${opts.id ?? ID}`);
    mkdirSync(dir, { recursive: true });
    const tar = `symbols-${p}-${opts.id ?? ID}.tar.gz`;
    const r = spawnSync('tar', ['-C', src, '-czf', join(dir, tar), ...(opts.tarArgs?.(p) ?? [p])]);
    expect(r.status, String(r.stderr)).toBe(0);
    rmSync(src, { recursive: true, force: true });
    const sum = createHash('sha256')
      .update(readFileSync(join(dir, tar)))
      .digest('hex');
    writeFileSync(join(dir, 'symbols.sha256'), `${sum}  ./${tar}\n`);
    if (opts.tamper === p) writeFileSync(join(dir, tar), 'not the attested bundle');
  }
  return base;
}

const stage = (base: string, id = ID) =>
  spawnSync('bash', [SCRIPT, join(base, 'in'), id, join(base, 'out')], { encoding: 'utf8' });

describe('upload-symbols stages only checked bundles (T-939, T-936 D7)', () => {
  it('stages both platforms of this build id', () => {
    const base = download({});
    const r = stage(base);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    for (const f of [
      'android/js/0.map',
      'android/mapping.txt',
      'ios/js/0.map',
      'ios/dsym/Autopilot.app.dSYM/Contents/Info.plist',
    ])
      expect(existsSync(join(base, 'out', f)), f).toBe(true);
  });

  it('stages a bundle with a long file list and the map packed first (no pipe race)', () => {
    // `tar | grep -q` under pipefail failed once the list passed about 4 KB with the map early.
    const many = (platform: string, src: string): void => {
      if (platform !== 'ios') return;
      for (let i = 0; i < 60; i += 1) {
        const d = join(
          src,
          platform,
          'dsym',
          `Some.Long.Framework.Name.${String(i)}.dSYM`,
          'Contents',
        );
        mkdirSync(d, { recursive: true });
        writeFileSync(join(d, 'Info.plist'), '<plist/>');
      }
    };
    for (let run = 0; run < 10; run += 1) {
      const base = download({
        extra: many,
        tarArgs: (p) => (p === 'ios' ? ['ios/js', 'ios/dsym'] : [p]),
      });
      const r = stage(base);
      expect(r.stderr).toBe('');
      expect(r.status).toBe(0);
    }
  });

  it('refuses a build id that is not 12 lowercase hex', () => {
    const base = download({});
    for (const id of ['0123456789AB', '0123456789a', '../../etc/xx', ''])
      expect(stage(base, id).status, id).toBe(1);
  });

  it('refuses when a platform bundle is missing or belongs to another build', () => {
    expect(stage(download({ skip: 'ios' })).status).toBe(1);
    expect(stage(download({ id: 'ffffffffffff' })).status).toBe(1);
  });

  it('refuses a bundle whose hash does not match its file', () => {
    const r = stage(download({ tamper: 'android' }));
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/hash/u);
  });

  it('refuses a bundle without the main Hermes map', () => {
    const r = stage(download({ noMap: 'ios' }));
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/js\/0\.map/u);
  });

  it('refuses links and entries outside the platform folder, and extracts nothing', () => {
    const link = download({
      extra: (p, src) => {
        if (p === 'android') symlinkSync('/etc/passwd', join(src, p, 'js', '1.map'));
      },
    });
    expect(stage(link).status).toBe(1);
    expect(existsSync(join(link, 'out'))).toBe(false);
    const other = download({
      extra: (p, src) => {
        if (p === 'ios') writeFileSync(join(src, 'android-extra.txt'), 'x');
      },
      tarArgs: (p) => (p === 'ios' ? [p, 'android-extra.txt'] : [p]),
    });
    const r = stage(other);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/outside ios\//u);
  });
});
