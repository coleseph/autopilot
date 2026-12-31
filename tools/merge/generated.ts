/**
 * `pnpm ci:generated`: every generated file on prep's own lists is exactly what its generator writes (T-887).
 *
 * Reviewers read the source and never these files, and the queue carries an approval past a change in them
 * (carry.ts). Some of them ship: the gateway's register decides which columns may reach a model. A hash of the
 * register inside the file proves nothing about the rest of it, so this rebuilds each file and compares it whole.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BUILDS, FORMAT_AFTER, REGISTER_GENERATORS, REGISTER_OUTPUTS } from './prep.ts';

const builds = BUILDS.filter((b) => b.comparedBy === undefined);

/** The files compared here; the rest name the test that compares them. */
export const checkedHere = (): string[] => [
  ...REGISTER_OUTPUTS,
  ...builds.flatMap((b) => b.outputs),
];

/** Rebuilds the files under `root` and names those that were not what their generator writes. */
export function staleFiles(root: string): string[] {
  const read = (p: string): string | undefined =>
    existsSync(join(root, p)) ? readFileSync(join(root, p), 'utf8') : undefined;
  const run = (cmd: string, args: readonly string[]): void => {
    execFileSync(cmd, args, { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
  };
  const files = checkedHere();
  const before = files.map(read);
  for (const [cmd, script] of REGISTER_GENERATORS)
    run(cmd, cmd === 'python3' ? ['-B', script] : [script]);
  for (const { command } of builds) run(command[0], command.slice(1));
  run('pnpm', ['exec', 'prettier', '--write', ...FORMAT_AFTER]);
  return files.filter((p, i) => before[i] === undefined || read(p) !== before[i]);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const stale = staleFiles(process.cwd());
  if (stale.length > 0) {
    console.error(
      `not what their generator writes (rebuilt now, commit them if the source is right):\n${stale.join('\n')}`,
    );
    process.exitCode = 1;
  } else console.log(`${String(checkedHere().length)} generated files match their generators`);
}
