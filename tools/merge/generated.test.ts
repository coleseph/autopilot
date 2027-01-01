import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkedHere, staleFiles } from './generated.ts';
import { BUILDS } from './prep.ts';

const root = resolve(import.meta.dirname, '../..');
let copy = '';

beforeAll(() => {
  // A copy of the tracked files, because the check rewrites what it finds stale.
  copy = mkdtempSync(join(tmpdir(), 'generated-'));
  const files = execFileSync(
    'git',
    // The launch gate reads the evidence it names, which may be a test or a workflow anywhere.
    ['ls-files', '-z', '--', '*.json', '.github', 'apps', 'docs', 'infra', 'tools', 'packages'],
    {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 1 << 26,
    },
  ).split('\0');
  for (const f of [
    ...files,
    '.semgrep/s3-fields.generated.yml',
    '.prettierrc.json',
    '.prettierignore',
  ])
    if (f !== '' && existsSync(join(root, f))) cpSync(join(root, f), join(copy, f));
  for (const dir of [
    'node_modules',
    'packages/contracts/node_modules',
    'packages/core/node_modules',
  ])
    symlinkSync(join(root, dir), join(copy, dir));
}, 60_000);
afterAll(() => {
  rmSync(copy, { recursive: true, force: true });
});

describe('generated files are what their generators write (T-887)', () => {
  it('names every file that was changed by hand, also when its register hash is still right', () => {
    expect(staleFiles(copy)).toEqual([]);
    const files = checkedHere();
    for (const f of files) {
      const text = readFileSync(join(copy, f), 'utf8');
      // threat-model.md is generated between its markers only; the prose around them is written by hand.
      const edited = text.includes("cls: 'S3'")
        ? text.replace("cls: 'S3'", "cls: 'S1'")
        : text.includes('<!-- END GENERATED')
          ? text.replace('<!-- END GENERATED', 'by hand\n<!-- END GENERATED')
          : `${text}\n// by hand\n`;
      writeFileSync(join(copy, f), edited);
    }
    expect(staleFiles(copy)).toEqual(files);
  }, 120_000);

  it('leaves out only files that their own test compares in full', () => {
    expect(BUILDS.filter((b) => b.comparedBy !== undefined).map((b) => b.comparedBy)).toEqual([
      'infra/test/snapshot.test.ts',
      'infra/test/auto-lane-split.test.ts',
    ]);
  });

  it('the security-docs job runs it, which a short ci run keeps', () => {
    const ci = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
    const job = /^ {2}security-docs:\n(?:(?: {4}.*)?\n)+/mu.exec(ci)?.[0] ?? '';
    expect(job).toContain('run: pnpm ci:generated');
    expect(job).not.toContain('light');
  });
});
