/** T-809: `pnpm merge:prep` on throwaway repositories, with the generators stubbed. */
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const M = 'packages/db/migrations';
let root: string;
let dir: string;
const sh = (...args: string[]): string =>
  execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const put = (path: string, text: string): void => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
};
const save = (): void => {
  sh('add', '-A');
  sh('commit', '-qm', 'x');
};
const journal = (...tags: string[]): string =>
  `${JSON.stringify({ version: '7', dialect: 'postgresql', entries: tags.map((tag, idx) => ({ idx, version: '7', when: idx + 1, tag, breakpoints: true })) }, null, 2)}\n`;
const migration = (...tags: string[]): void => {
  put(`${M}/${tags.at(-1) ?? ''}.sql`, `-- ${tags.at(-1) ?? ''}\n`);
  put(`${M}/meta/_journal.json`, journal(...tags));
};
const prep = (): { status: number | null; err: string } => {
  const r = spawnSync(
    process.execPath,
    [
      '--experimental-strip-types',
      '--no-warnings',
      fileURLToPath(new URL('prep.ts', import.meta.url)),
    ],
    {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${root}/bin:${process.env['PATH'] ?? ''}` },
    },
  );
  return { status: r.status, err: r.stderr };
};
const tags = (): string[] =>
  (
    JSON.parse(readFileSync(join(dir, M, 'meta/_journal.json'), 'utf8')) as {
      entries: { tag: string }[];
    }
  ).entries.map((e) => e.tag);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'prep-'));
  mkdirSync(join(root, 'bin'));
  for (const stub of ['node', 'pnpm', 'python3']) {
    // Each stub notes how it was called, so a test can see which generators ran.
    writeFileSync(
      join(root, 'bin', stub),
      `#!/bin/sh\necho "${stub} $*" >> "${root}/ran"\nexit 0\n`,
    );
    chmodSync(join(root, 'bin', stub), 0o755);
  }
  dir = join(root, 'repo');
  mkdirSync(dir);
  sh('init', '-q', '-b', 'main');
  sh('config', 'user.email', 't@example.test');
  sh('config', 'user.name', 't');
  put('pnpm-lock.yaml', 'x\n');
  put('src.txt', 'one\n');
  migration('0000_a');
  save();
  sh('remote', 'add', 'origin', dir);
  sh('checkout', '-qb', 'pr');
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

// Each test starts dozens of git processes, which can pass 5 s on a busy runner.
describe('merge:prep', { timeout: 60_000 }, () => {
  it('renumbers a migration main beat, with its mentions, and is idempotent', () => {
    migration('0000_a', '0001_mine');
    put('notes.txt', 'see 0001_mine.sql\n');
    save();
    sh('checkout', '-q', 'main');
    migration('0000_a', '0001_theirs');
    save();
    sh('checkout', '-q', 'pr');

    expect(prep()).toMatchObject({ status: 0 });
    expect(tags()).toEqual(['0000_a', '0001_theirs', '0002_mine']);
    expect(existsSync(join(dir, M, '0001_mine.sql'))).toBe(false);
    expect(readFileSync(join(dir, 'notes.txt'), 'utf8')).toBe('see 0002_mine.sql\n');
    expect(sh('status', '--porcelain')).toBe('');

    const head = sh('rev-parse', 'HEAD');
    put(`${M}/meta/0002_snapshot.json`, '{}\n');
    save();
    const again = sh('rev-parse', 'HEAD');
    expect(prep()).toMatchObject({ status: 0 });
    expect(sh('rev-parse', 'HEAD')).toBe(again);
    expect(again).not.toBe(head);
  });

  it("keeps main's snapshot when the branch has main's schema", () => {
    sh('checkout', '-q', 'main');
    put(`${M}/meta/0000_snapshot.json`, '{"id":"main"}\n');
    save();
    sh('checkout', '-qB', 'pr');
    put(`${M}/meta/0000_snapshot.json`, '{"id":"rebuilt"}\n');
    put(`${M}/meta/0001_snapshot.json`, '{"id":"stray"}\n');
    save();

    expect(prep()).toMatchObject({ status: 0 });
    expect(sh('diff', '--name-only', 'main', 'HEAD')).toBe('');
  });

  it('stops on a real conflict and leaves the branch as it was', () => {
    put('src.txt', 'mine\n');
    save();
    const head = sh('rev-parse', 'HEAD');
    sh('checkout', '-q', 'main');
    put('src.txt', 'theirs\n');
    save();
    sh('checkout', '-q', 'pr');
    const r = prep();
    expect(r.status).toBe(1);
    expect(r.err).toContain('src.txt');
    expect(sh('rev-parse', 'HEAD')).toBe(head);
    expect(sh('status', '--porcelain')).toBe('');
  });

  it("takes main's register outputs on a conflict and rebuilds them, without stopping", () => {
    const out = 'packages/llm-gateway/src/register.generated.ts';
    put('docs/security/tools/gen.py', '# generator\n');
    put('packages/llm-gateway/scripts/gen_register.py', '# generator\n');
    put('tools/privacy/gen-register.py', '# generator\n');
    put('packages/core/src/privacy/register.generated.ts', 'export const R = 1;\n');
    put(out, "export const REGISTER_HASH = 'base';\n");
    save();
    sh('checkout', '-q', 'main');
    sh('merge', '-q', 'pr');
    put(out, "export const REGISTER_HASH = 'main';\n");
    save();
    sh('checkout', '-q', 'pr');
    put(out, "export const REGISTER_HASH = 'mine';\n");
    save();

    expect(prep()).toMatchObject({ status: 0 });
    // The stubbed generator leaves main's copy; the real one rebuilds it from the merged register.
    expect(readFileSync(join(dir, out), 'utf8')).toBe("export const REGISTER_HASH = 'main';\n");
    const ran = readFileSync(join(root, 'ran'), 'utf8');
    expect(ran).toContain('python3 -B docs/security/tools/gen.py');
    expect(ran).toContain('python3 -B packages/llm-gateway/scripts/gen_register.py');
    expect(ran).toContain('python3 -B tools/privacy/gen-register.py');
    expect(ran).toContain(
      'pnpm exec prettier --write packages/core/src/privacy/register.generated.ts',
    );
    // Its script is not in this tree, so the observability generator is not run.
    expect(ran).not.toContain('gen-classification.mjs');
    expect(sh('status', '--porcelain')).toBe('');
  });

  it('counts the launch gate again when both sides added a threat (T-887)', () => {
    // Both sides moved the count from 2 to 3, so git merges them without a conflict, and it stays 3.
    const count = 'docs/security/launch-gate.json';
    writeFileSync(
      join(root, 'bin/python3'),
      `#!/bin/sh\ncase "$*" in *launch_gate.py) grep -c TM- threats.txt > ${count};; esac\n`,
    );
    put('docs/security/tools/launch_gate.py', '# generator\n');
    put('threats.txt', 'TM-1\nx\ny\nz\nTM-2\n');
    put(count, '2\n');
    save();
    sh('checkout', '-q', 'main');
    sh('merge', '-q', 'pr');
    put('threats.txt', 'TM-0\nTM-1\nx\ny\nz\nTM-2\n');
    put(count, '3\n');
    save();
    sh('checkout', '-q', 'pr');
    put('threats.txt', 'TM-1\nx\ny\nz\nTM-2\nTM-3\n');
    put(count, '3\n');
    save();
    expect(prep()).toMatchObject({ status: 0 });
    expect(readFileSync(join(dir, count), 'utf8').trim()).toBe('4');
    expect(sh('status', '--porcelain')).toBe('');
  });

  it('keeps the prose of both sides in a file generated in part, and stops on two edits of it (T-887)', () => {
    const file = 'docs/security/threat-model.md';
    const doc = (first: string, rows: string, last: string): string =>
      `${first}\n\n<!-- BEGIN GENERATED: threats -->\n${rows}\n<!-- END GENERATED: threats -->\n\n${last}\n`;
    put('docs/security/tools/gen.py', '# generator\n');
    put(file, doc('first', 'base rows', 'last'));
    save();
    sh('checkout', '-q', 'main');
    sh('merge', '-q', 'pr');
    put(file, doc('first', 'main rows', "main's last"));
    save();
    sh('checkout', '-q', 'pr');
    put(file, doc('my first', 'my rows', 'last'));
    save();
    expect(prep()).toMatchObject({ status: 0 });
    // The stubbed generator leaves the part between the markers empty; the real one fills it.
    expect(readFileSync(join(dir, file), 'utf8')).toBe(
      doc('my first', '', "main's last").replace('-->\n\n<!-- END', '-->\n<!-- END'),
    );

    sh('checkout', '-q', 'main');
    put(file, doc("main's first", 'more main rows', "main's last"));
    save();
    sh('checkout', '-q', 'pr');
    put(file, doc('my other first', 'my rows', "main's last"));
    save();
    const r = prep();
    expect(r.status).toBe(1);
    expect(r.err).toContain(file);
  });

  it('stops on two edits of one register row and says so by file (T-861 AC 3)', () => {
    const rows = 'docs/security/register/tables/01_identity.py';
    put(rows, 'table("users", "S1")\n');
    save();
    sh('checkout', '-q', 'main');
    sh('merge', '-q', 'pr');
    put(rows, 'table("users", "S2")\n');
    save();
    sh('checkout', '-q', 'pr');
    put(rows, 'table("users", "S3")\n');
    save();
    const head = sh('rev-parse', 'HEAD');
    const r = prep();
    expect(r.status).toBe(1);
    expect(r.err).toContain(rows);
    expect(sh('rev-parse', 'HEAD')).toBe(head);
    expect(sh('status', '--porcelain')).toBe('');
  });

  it('merges trace reasons by criterion, and stops on two reasons for one (T-887)', () => {
    const reasons = 'docs/plan/trace-reasons.json';
    const file = (e: Record<string, string>): string =>
      `${JSON.stringify(
        Object.fromEntries(Object.entries(e).map(([k, reason]) => [k, { reason }])),
        null,
        2,
      )}\n`;
    put(reasons, file({ 'T-1 AC 1': 'a', 'T-2 AC 1': 'b' }));
    save();
    sh('checkout', '-q', 'main');
    sh('merge', '-q', 'pr');
    put(reasons, file({ 'T-1 AC 1': 'a', 'T-3 AC 1': 'main' }));
    save();
    sh('checkout', '-q', 'pr');
    put(reasons, file({ 'T-1 AC 1': 'a', 'T-2 AC 1': 'b', 'T-4 AC 1': 'mine' }));
    save();
    expect(prep()).toMatchObject({ status: 0 });
    expect(readFileSync(join(dir, reasons), 'utf8')).toBe(
      file({ 'T-1 AC 1': 'a', 'T-3 AC 1': 'main', 'T-4 AC 1': 'mine' }),
    );

    sh('checkout', '-q', 'main');
    put(reasons, file({ 'T-1 AC 1': 'one way' }));
    save();
    sh('checkout', '-q', 'pr');
    put(reasons, file({ 'T-1 AC 1': 'another' }));
    save();
    expect(prep()).toMatchObject({ status: 1 });
    expect(sh('status', '--porcelain')).toBe('');
  });

  it("takes main's budget of unused exports when both sides lowered it (T-887)", () => {
    const budget = 'tools/ci/unused-exports-budget.json';
    const file = (exports: number, types: number): string =>
      `${JSON.stringify({ exports, types }, null, 2)}\n`;
    put(budget, file(245, 76));
    save();
    sh('checkout', '-q', 'main');
    sh('merge', '-q', 'pr');
    put(budget, file(241, 75));
    save();
    sh('checkout', '-q', 'pr');
    put(budget, file(242, 75));
    save();
    expect(prep()).toMatchObject({ status: 0 });
    expect(readFileSync(join(dir, budget), 'utf8')).toBe(file(241, 75));
  });

  it('rebuilds the infra snapshot when both sides changed it, and only then', () => {
    const snap = 'infra/test/__snapshots__/snapshot.test.ts.snap';
    put('infra/test/snapshot.test.ts', '// test\n');
    put(snap, 'base\n');
    save();
    sh('checkout', '-q', 'main');
    sh('merge', '-q', 'pr');
    sh('checkout', '-q', 'pr');
    put(snap, 'mine\n');
    save();
    const command = 'pnpm exec vitest run infra/test/snapshot.test.ts -u';
    const ran = (): string =>
      existsSync(join(root, 'ran')) ? readFileSync(join(root, 'ran'), 'utf8') : '';
    expect(prep()).toMatchObject({ status: 0 });
    expect(ran()).not.toContain(command);

    sh('checkout', '-q', 'main');
    put(snap, 'theirs\n');
    save();
    sh('checkout', '-q', 'pr');
    expect(prep()).toMatchObject({ status: 0 });
    expect(ran()).toContain(command);
  });

  it('puts the branch back when a generator refuses the merged files', () => {
    put('docs/security/tools/gen.py', '# generator\n');
    save();
    const head = sh('rev-parse', 'HEAD');
    sh('checkout', '-q', 'main');
    put('src.txt', 'two\n');
    save();
    sh('checkout', '-q', 'pr');
    writeFileSync(join(root, 'bin', 'python3'), '#!/bin/sh\nexit 1\n');
    expect(prep().status).toBe(1);
    expect(sh('rev-parse', 'HEAD')).toBe(head);
    expect(sh('status', '--porcelain')).toBe('');
  });

  it('refuses a branch that edits a merged migration', () => {
    put(`${M}/0000_a.sql`, '-- changed\n');
    save();
    const r = prep();
    expect(r.status).toBe(1);
    expect(r.err).toContain('already merged');
  });

  it('refuses uncommitted changes', () => {
    put('src.txt', 'dirty\n');
    expect(prep().status).toBe(1);
  });
});
