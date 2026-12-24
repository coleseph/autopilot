/**
 * CLI for the compatibility jobs (T-815):
 *   targets      BASE_SHA, GITHUB_REPOSITORY, GH_TOKEN      prints the target commits as JSON
 *   diff         --new <migrations folder> --targets-dir <dir of <sha>/ worktrees> --targets <json>
 *                (DATABASE_URL; COMPAT_RESET_ROLES=1 on a throwaway server)
 *   suite-files  --root <old checkout> [--fallback <this checkout>]                  prints the files
 */
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  addedFiles,
  checkCompat,
  formatReport,
  gitIsAncestor,
  resolveTargets,
  type Target,
} from './compat.ts';
import { catalogOfFolder } from './compat-db.ts';
import { suiteFiles } from './compat-suite.ts';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}
const need = (name: string): string => {
  const v = arg(name);
  if (v === undefined) throw new Error(`--${name} is required`);
  return v;
};

async function targets(): Promise<number> {
  const env = z
    .object({
      BASE_SHA: z.string().regex(/^[0-9a-f]{40}$/u),
      GITHUB_REPOSITORY: z.string().regex(/^[\w.-]+\/[\w.-]+$/u),
      GH_TOKEN: z.string().min(1),
    })
    .parse(process.env);
  const list = await resolveTargets({
    base: env.BASE_SHA,
    repo: env.GITHUB_REPOSITORY,
    fetchJson: async (path) => {
      const res = await fetch(`https://api.github.com${path}`, {
        headers: {
          authorization: `Bearer ${env.GH_TOKEN}`,
          accept: 'application/vnd.github+json',
          'x-github-api-version': '2022-11-28',
        },
      });
      if (!res.ok) throw new Error(`GitHub ${path}: ${String(res.status)}`);
      return res.json();
    },
  });
  console.log(JSON.stringify(list));
  return 0;
}

async function diff(): Promise<number> {
  const url = z.string().min(1).parse(process.env['DATABASE_URL']);
  const next = need('new');
  const dir = need('targets-dir');
  const shas = z
    .array(z.string().regex(/^[0-9a-f]{40}$/u))
    .min(1)
    .parse(JSON.parse(need('targets')));
  const nextCatalog = await catalogOfFolder(url, next);
  const list: Target[] = [];
  for (const sha of shas) {
    const folder = join(dir, sha, 'packages/db/migrations');
    if (!existsSync(folder)) throw new Error(`no worktree for ${sha} at ${folder}`);
    list.push({
      sha,
      catalog: await catalogOfFolder(url, folder),
      added: addedFiles(folder, next),
    });
  }
  const report = checkCompat({ next: nextCatalog, targets: list, isAncestor: gitIsAncestor });
  const text = formatReport(report);
  console.log(text);
  const summary = process.env['GITHUB_STEP_SUMMARY'];
  if (summary !== undefined) writeFileSync(summary, `\`\`\`\n${text}\n\`\`\`\n`, { flag: 'a' });
  return report.ok ? 0 : 1;
}

function suite(): number {
  console.log(suiteFiles(need('root'), arg('fallback') ?? process.cwd()).join('\n'));
  return 0;
}

const mode = process.argv[2];
const run =
  mode === 'targets'
    ? targets()
    : mode === 'diff'
      ? diff()
      : mode === 'suite-files'
        ? Promise.resolve(suite())
        : Promise.reject(new Error('usage: targets | diff | suite-files'));
run.then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(2);
  },
);
