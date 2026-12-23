// T-701 AC 4: no service factory in apps/api, apps/workers or apps/admin is referenced only by
// tests. A factory is an exported `create*`, `build*`, `register*` or `make*` function; it is live
// when any non-test source file other than its own mentions its name. A dead factory is wiring that
// production never runs: wire it from a composition root or delete it.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface DeadFactory {
  readonly name: string;
  readonly file: string;
}

// packages/kv holds the API's store factories, moved out of apps/api/src/auth in T-714.
const APPS = ['apps/api/src', 'apps/workers/src', 'apps/admin/src', 'packages/kv/src'];

/**
 * Known gaps: factories that exist ahead of their composition, each with the item that wires it.
 * The check fails on a dead factory missing here and on an entry here that is no longer dead, so
 * this list only ever shrinks to empty.
 */
export const KNOWN_GAPS: Readonly<Record<string, string>> = Object.freeze({
  createValkeyKv: 'T-709: the API composes the shared KV store (prod refuses MemoryKv until then)',
  createDbAutoKill: 'T-409: the runner reads auto.kill once the Auto lane is composed',
  createEcsLauncher: 'T-409: the worker composes the runner launcher with autoAvailable',
  registerAutoAttempt: 'T-409: workflow.submit (UNCONSUMED_TOPICS) is wired with the launcher',
  createWorkerDiscoveryRuntime:
    'T-703: the discovery scheduler builds its tick runtime (shared crawl budget, metrics) here',
  createPushGone:
    'T-717: the worker composes the push sender, target loader and this with the SES sender (part 2/5)',
  createSesEmailSender:
    'T-717 part 5: boot-general composes SES with NOTIFY_KEYS and the mail infra (mail.ts)',
  createSqsQueue:
    'T-717 part 5: the worker runs the SES events loop once the queue URL is injected (mail.ts)',
  createHostBlocklist:
    'T-605b: compose site publishing (sites bucket, publisher, route, blocklist feed)',
});
/** Where a live reference may come from: every app and package source tree. */
const SEARCH = ['apps', 'packages', 'tools'];
/** The checker names the known gaps itself; that must not count as a reference. */
const SELF = 'tools/ci/dead-factories.ts';
const FACTORY = /^export\s+(?:async\s+)?function\s+((?:create|build|register|make)[A-Z]\w*)/gmu;
const SKIP_DIR = new Set([
  'node_modules',
  'dist',
  '.next',
  'coverage',
  '__fixtures__',
  '__tests__',
]);

export const isTestFile = (path: string): boolean =>
  /\.(test|spec|fixture)\.tsx?$/u.test(path) || /\/(__tests__|__fixtures__|test)\//u.test(path);

function walk(dir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    if (SKIP_DIR.has(name)) return [];
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/u.test(name) ? [p] : [];
  });
}

/** Exported factory names in one source text. */
export function factoriesIn(text: string): string[] {
  return [...text.matchAll(FACTORY)].map((m) => m[1] ?? '').filter((n) => n !== '');
}

/** Factories no non-test file (other than the defining one) names. */
export function findDeadFactories(
  sources: ReadonlyMap<string, string>,
  appRoots: readonly string[] = APPS,
): DeadFactory[] {
  const live = [...sources].filter(([file]) => !isTestFile(file));
  const out: DeadFactory[] = [];
  for (const [file, text] of live) {
    if (!appRoots.some((r) => file.startsWith(`${r}/`))) continue;
    for (const name of factoriesIn(text)) {
      const word = new RegExp(`\\b${name}\\b`, 'gu');
      const usedHere = (text.match(word) ?? []).length > 1;
      if (!usedHere && !live.some(([other, body]) => other !== file && body.match(word) !== null))
        out.push({ name, file });
    }
  }
  return out.sort((a, b) => a.file.localeCompare(b.file) || a.name.localeCompare(b.name));
}

export function loadSources(root: string): Map<string, string> {
  const files = SEARCH.flatMap((d) => walk(join(root, d)));
  return new Map(
    files
      .map((f) => relative(root, f).split('\\').join('/'))
      .filter((rel) => rel !== SELF)
      .map((rel) => [rel, readFileSync(join(root, rel), 'utf8')]),
  );
}

/** Problems: dead factories not in KNOWN_GAPS, and KNOWN_GAPS entries that are live now. */
export function checkFactories(
  dead: readonly DeadFactory[],
  known: Readonly<Record<string, string>> = KNOWN_GAPS,
): string[] {
  const names = new Set(dead.map((d) => d.name));
  return [
    ...dead
      .filter((d) => known[d.name] === undefined)
      .map((d) => `${d.file}: ${d.name} is referenced only by tests (wire it or delete it)`),
    ...Object.keys(known)
      .filter((n) => !names.has(n))
      .map((n) => `${n} is live now: remove it from KNOWN_GAPS in tools/ci/dead-factories.ts`),
  ];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const problems = checkFactories(findDeadFactories(loadSources(root)));
  for (const p of problems) process.stderr.write(`${p}\n`);
  process.exitCode = problems.length > 0 ? 1 : 0;
}
