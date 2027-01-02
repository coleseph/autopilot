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
import { BUILDS, EXPORTS_BUDGET, isGenerated, LOCKFILE } from './prep.ts';

const root = resolve(import.meta.dirname, '../..');
let copy = '';

beforeAll(() => {
  // A copy of the tracked files, because the check rewrites what it finds stale.
  copy = mkdtempSync(join(tmpdir(), 'generated-'));
  // Every tracked file: the launch gate looks for its evidence anywhere in the repository.
  const files = execFileSync('git', ['ls-files', '-z'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 1 << 26,
  }).split('\0');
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

  /** What fails in CI when a file that reviewers never read is not what it should be. */
  const STEPS: readonly (readonly [RegExp, string, string])[] = [
    [/^pnpm-lock\.yaml$/u, 'install', 'run: pnpm dedupe --check'],
    [/^tools\/ci\/unused-exports-budget\.json$/u, 'lint', 'run: pnpm ci:unused-exports'],
    // journal.test.ts and snapshot-chain.test.ts, the second with drizzle-kit itself.
    [/^packages\/db\/migrations\/meta\//u, 'unit', 'run: pnpm test:coverage'],
    [/^infra\/test\//u, 'infra', 'run: pnpm --filter @autopilot/infra test'],
  ];
  const tracked = (): string[] =>
    execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 })
      .split('\0')
      .filter(isGenerated);

  it('a CI step stands behind every file that reviewers do not read', () => {
    const ci = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
    const jobs = new Map(
      [...ci.matchAll(/^ {2}([a-z-]+):\n(?:(?: {4}.*)?\n)+/gmu)].map((m) => [m[1], m[0]]),
    );
    const files = tracked();
    expect(files).toEqual(expect.arrayContaining([LOCKFILE, EXPORTS_BUDGET, ...checkedHere()]));
    const bare = files.filter((f) => {
      const [, job, step] = checkedHere().includes(f)
        ? [f, 'security-docs', 'run: pnpm ci:generated']
        : (STEPS.find(([path]) => path.test(f)) ?? [f, '', '-']);
      return jobs.get(job)?.includes(step) !== true;
    });
    expect(bare).toEqual([]);
    // A hand-written page is never taken for one: an approval would carry past an edit of it.
    expect(isGenerated('docs/plan/16_TRACEABILITY.md')).toBe(false);
    // A short run on a pull request keeps the job that rebuilds them; the train runs every job.
    expect(jobs.get('security-docs')).not.toContain('light');
  });
});
