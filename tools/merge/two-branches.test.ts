/**
 * T-861 AC 1 and 2, with this repository's own files and generators: two branches each add a table with
 * its register row, land one after the other, and `pnpm merge:prep` needs no hand edit in between.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
/** What the generators read and write, and the configuration they need. */
const PARTS = [
  ...['docs', 'tools', '.semgrep', 'package.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml'],
  ...['tsconfig.base.json', '.prettierrc.json', '.prettierignore', '.gitignore'],
  ...['packages/contracts', 'packages/core', 'packages/db'],
  ...['packages/llm-gateway', 'packages/observability'],
];
const M = 'packages/db/migrations';
const JOURNAL = `${M}/meta/_journal.json`;
const GENERATORS: readonly (readonly [string, ...string[]])[] = [
  ['python3', '-B', 'docs/security/tools/gen.py'],
  ['python3', '-B', 'packages/llm-gateway/scripts/gen_register.py'],
  ['node', 'tools/observability/gen-classification.mjs'],
  ['python3', '-B', 'tools/privacy/gen-register.py'],
  ['pnpm', 'exec', 'prettier', '--write', 'packages/core/src/privacy/register.generated.ts'],
];

let root: string;
let dir: string;
const at = (path: string): string => join(dir, path);
const read = (path: string): string => readFileSync(at(path), 'utf8');
const exec = (cmd: string, ...args: string[]): string =>
  execFileSync(cmd, args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const git = (...args: string[]): string => exec('git', ...args);
const regenerate = (): void => {
  for (const [cmd, ...args] of GENERATORS) exec(cmd, ...args);
};
const edit = (path: string, change: (text: string) => string): void => {
  const before = read(path);
  const after = change(before);
  if (after === before) throw new Error(`${path} was not changed`);
  writeFileSync(at(path), after);
};
interface Entry {
  idx: number;
  version: string;
  when: number;
  tag: string;
  breakpoints: boolean;
}
const entries = (): Entry[] => (JSON.parse(read(JOURNAL)) as { entries: Entry[] }).entries;

/** What an item with one table commits: the same places for both branches, always at the end. */
function addTable(table: string): void {
  const file = table.replaceAll('_', '-');
  const tag = `${String(entries().length).padStart(4, '0')}_${table}`;
  writeFileSync(
    at(`packages/db/src/schema/${file}.ts`),
    `import { pgTable, text } from 'drizzle-orm/pg-core';\nexport const ${table} = pgTable('${table}', { note: text('note') });\n`,
  );
  appendFileSync(at('packages/db/src/schema/index.ts'), `export * from './${file}.js';\n`);
  // Both use a file that is there, which is the harder case; a new file cannot collide at all.
  const area = readdirSync(at('docs/security/register/tables')).sort().at(-1) ?? '';
  appendFileSync(
    at(`docs/security/register/tables/${area}`),
    `table("${table}", "Platform", "system", "T-861", "kept", [("note", "S0")])\n`,
  );
  edit('packages/db/src/table-owners.ts', (t) =>
    t.replace(
      /\n\};\n$/u,
      `\n  ${table}: { side: 'system', why: 'Platform: a test (T-861)' },\n};\n`,
    ),
  );
  edit('packages/core/src/privacy/retention-rules.ts', (t) =>
    t.replace(
      /\n\];\n$/u,
      `\n  {\n    table: '${table}',\n    register: 'kept',\n    rule: { kind: 'keep', reason: '${table}' },\n  },\n];\n`,
    ),
  );
  writeFileSync(at(`${M}/${tag}.sql`), `CREATE TABLE "${table}" ("note" text);\n`);
  edit(JOURNAL, (t) => {
    const journal = JSON.parse(t) as { entries: Entry[] };
    const last = journal.entries.at(-1);
    if (last === undefined) throw new Error('the journal is empty');
    journal.entries.push({ ...last, idx: last.idx + 1, when: last.when + 1, tag });
    return `${JSON.stringify(journal, null, 2)}\n`;
  });
  exec('node', 'packages/db/scripts/refresh-snapshot.mjs');
  regenerate();
  git('add', '-A');
  git('commit', '-qm', table);
}
const prep = (): { status: number | null; out: string } => {
  const script = join(ROOT, 'tools/merge/prep.ts');
  const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', script], {
    cwd: dir,
    encoding: 'utf8',
  });
  return { status: r.status, out: r.stdout + r.stderr };
};
const land = (branch: string): void => {
  git('checkout', '-q', 'main');
  git('merge', '-q', '--squash', branch);
  git('commit', '-qm', `land ${branch}`);
};

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'two-branches-'));
  dir = join(root, 'repo');
  const files = execFileSync('git', ['ls-files', '-z', '-co', '--exclude-standard', ...PARTS], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  for (const f of files.split('\0').filter((p) => p !== '' && existsSync(join(ROOT, p)))) {
    mkdirSync(dirname(at(f)), { recursive: true });
    cpSync(join(ROOT, f), at(f));
  }
  for (const p of ['.', ...PARTS.filter((f) => f.startsWith('packages/'))])
    if (existsSync(join(ROOT, p, 'node_modules')))
      symlinkSync(join(ROOT, p, 'node_modules'), at(join(p, 'node_modules')));
  git('init', '-q', '-b', 'main');
  // The links are not covered by `node_modules/` in .gitignore, which means a directory.
  appendFileSync(at('.git/info/exclude'), 'node_modules\n');
  git('config', 'user.email', 't@example.test');
  git('config', 'user.name', 't');
  git('add', '-A');
  git('commit', '-qm', 'main');
  git('remote', 'add', 'origin', dir);
}, 60_000);
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('two branches that each add a table', () => {
  it('land one after the other with no hand edit (T-861 AC 1, 2)', { timeout: 120_000 }, () => {
    const count = entries().length;
    git('checkout', '-qb', 'first');
    addTable('t861_first');
    git('checkout', '-q', 'main');
    git('checkout', '-qb', 'second');
    addTable('t861_second');
    land('first');
    git('checkout', '-q', 'second');

    const done = prep();
    expect(done.status, done.out).toBe(0);
    expect(done.out).toContain('kept the rows of both sides in packages/db/src/table-owners.ts');
    expect(git('status', '--porcelain')).toBe('');
    land('second');

    expect(
      entries()
        .slice(count)
        .map((e) => e.tag.slice(5)),
    ).toEqual(['t861_first', 't861_second']);
    for (const f of [
      'docs/security/data-classification.md',
      'packages/core/src/privacy/register.generated.ts',
      'packages/llm-gateway/src/register.generated.ts',
      'packages/observability/src/classification.generated.ts',
      'packages/core/src/privacy/retention-rules.ts',
      'packages/db/src/table-owners.ts',
      `${M}/meta/${String(count + 1).padStart(4, '0')}_snapshot.json`,
    ])
      for (const table of ['t861_first', 't861_second']) expect(read(f), f).toContain(table);
    // What landed is what the generators write from it, which is what CI compares with.
    regenerate();
    expect(git('status', '--porcelain')).toBe('');
    exec('python3', '-B', 'docs/security/tools/check.py');
  });
});
