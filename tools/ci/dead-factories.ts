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
  createDbAutoKill: 'T-409: the runner reads auto.kill once the Auto lane is composed',
  createEcsLauncher: 'T-409: the worker composes the runner launcher with autoAvailable',
  registerAutoAttempt: 'T-409: workflow.submit (UNCONSUMED_TOPICS) is wired with the launcher',
  createHostBlocklist:
    'T-605b: compose site publishing (sites bucket, publisher, route, blocklist feed)',
  createRdapLookup: 'T-966: the verifier worker role (part 2b) builds its ports with it',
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

// T-803 (audit 2 F-28): an optional function-typed dependency that no composition root supplies is
// a signal computed and dropped. The privacy service took `revokeSessions?` and the root never
// passed it, so a deletion request left every session live; three billing signals had the same
// shape. A member counts as supplied when a composition root (compose*, boot*, main, start or
// app in apps/api, apps/workers or apps/admin) names it as a property. Otherwise it is listed here
// with why and who supplies it. The list only shrinks: a waiver whose member is now supplied (or
// gone) fails the check.
const HOOK_APPS = ['apps/api/src', 'apps/workers/src', 'apps/admin/src'];
const ROOT_FILE = /(?:^|\/)(?:compose[^/]*|boot[^/]*|main|start|app)\.ts$/u;
const DEPENDENCY_INTERFACE =
  /export interface (\w+(?:Deps|Options|Opts|Wiring))\b[^{]*\{([\s\S]*?)\n\}/gu;
const OPTIONAL_FUNCTION = /^\s*(?:readonly\s+)?(\w+)\?:\s*(?:\(|\w+<[^>]*>\s*\()/gmu;

export interface UnwiredHook {
  readonly key: string;
  readonly file: string;
}

/** Optional function-typed members of dependency interfaces that no composition root names. */
export function findUnwiredHooks(sources: ReadonlyMap<string, string>): UnwiredHook[] {
  const live = [...sources].filter(
    ([file]) => !isTestFile(file) && HOOK_APPS.some((r) => file.startsWith(`${r}/`)),
  );
  const roots = live
    .filter(([file]) => ROOT_FILE.test(file))
    .map(([, text]) => text)
    .join('\n');
  const out: UnwiredHook[] = [];
  for (const [file, text] of live) {
    for (const iface of text.matchAll(DEPENDENCY_INTERFACE)) {
      for (const member of (iface[2] ?? '').matchAll(OPTIONAL_FUNCTION)) {
        const name = member[1] ?? '';
        if (!new RegExp(`\\b${name}\\s*[:,]`, 'u').test(roots))
          out.push({ key: `${iface[1] ?? ''}.${name}`, file });
      }
    }
  }
  return out.sort((a, b) => a.key.localeCompare(b.key));
}

/**
 * Known unwired hooks, each with why and who supplies it. Test seams are defaults the production
 * code replaces with its own behaviour; the rest are real signals waiting on an item.
 */
export const KNOWN_UNWIRED_HOOKS: Readonly<Record<string, string>> = Object.freeze({
  'BuildOptions.extraRoutes': 'test seam: routes only tests add; production adds none',
  'AgentRunDeps.killSwitchFor': 'test seam: production uses the database kill switch default',
  'DraftDeps.tailor': 'test seam: production uses tailorResumeForJob',
  'DraftDeps.cover': 'test seam: production uses composeCoverLetterForJob',
  'WorkerWiring.onClosedJobSkipped':
    'T-803 follow-up: log and count the ids the closed-job sweep skipped (a race, never permanent)',
  'WorkerWiring.onRun': 'supplied inside breakglass/aws.ts, not by a root file',
  'StartWorkerOptions.exit': 'test seam: production exits the process',
  'SchedulerOptions.random': 'test seam: production uses Math.random for jitter',
  'SourceFinderDeps.clockMs': 'test seam: production measures a run with Date.now (T-971)',
});

/** Problems: unwired hooks not in the waiver list, and waivers whose hook is wired or gone. */
export function checkHooks(
  unwired: readonly UnwiredHook[],
  known: Readonly<Record<string, string>> = KNOWN_UNWIRED_HOOKS,
): string[] {
  const keys = new Set(unwired.map((h) => h.key));
  return [
    ...unwired
      .filter((h) => known[h.key] === undefined)
      .map(
        (h) =>
          `${h.file}: ${h.key} is optional and no composition root supplies it (supply it, make it required, or list it in KNOWN_UNWIRED_HOOKS with the item)`,
      ),
    ...Object.keys(known)
      .filter((k) => !keys.has(k))
      .map((k) => `${k} is wired or gone: remove it from KNOWN_UNWIRED_HOOKS`),
  ];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const sources = loadSources(root);
  const problems = [
    ...checkFactories(findDeadFactories(sources)),
    ...checkHooks(findUnwiredHooks(sources)),
  ];
  for (const p of problems) process.stderr.write(`${p}\n`);
  process.exitCode = problems.length > 0 ? 1 : 0;
}
