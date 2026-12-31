/** Which pull requests can affect each other, from the files they change and the workspaces' own dependencies (T-809). */
import { readdirSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import { areaOf } from './slow.ts';

/** Workspace directory to the workspace directories it depends on, directly or not. */
export type Deps = ReadonlyMap<string, ReadonlySet<string>>;

const Manifest = z.object({
  name: z.string(),
  dependencies: z.record(z.string(), z.string()).optional(),
  devDependencies: z.record(z.string(), z.string()).optional(),
});

export function workspaceDeps(root: string): Deps {
  const dirs = ['apps', 'packages'].flatMap((d) =>
    readdirSync(`${root}/${d}`).map((n) => `${d}/${n}`),
  );
  const manifests = new Map(
    dirs.map((d) => [
      d,
      Manifest.parse(JSON.parse(readFileSync(`${root}/${d}/package.json`, 'utf8'))),
    ]),
  );
  const dirOf = new Map([...manifests].map(([d, m]) => [m.name, d]));
  const direct = (d: string): string[] => {
    const m = manifests.get(d);
    return Object.keys({ ...m?.dependencies, ...m?.devDependencies }).flatMap(
      (n) => dirOf.get(n) ?? [],
    );
  };
  const closure = (d: string): Set<string> => {
    const seen = new Set<string>();
    const todo = direct(d);
    for (let next = todo.pop(); next !== undefined; next = todo.pop()) {
      if (seen.has(next)) continue;
      seen.add(next);
      todo.push(...direct(next));
    }
    return seen;
  };
  return new Map(dirs.map((d) => [d, closure(d)]));
}

/**
 * Whether what landed on main since the branch last took it could break the branch: a file both
 * changed, the same workspace, or one that the other builds on. Such a branch must be tested again
 * on the new main. Everything else may land on the result it has.
 */
export function overlap(
  ours: readonly string[],
  landed: readonly string[],
  deps: Deps,
): string | undefined {
  const mine = new Set(ours);
  const both = landed.find((p) => mine.has(p));
  if (both !== undefined) return both;
  const a = new Set(ours.map(areaOf).filter((x) => x !== 'docs'));
  const b = new Set(landed.map(areaOf).filter((x) => x !== 'docs'));
  if (a.size === 0 || b.size === 0) return undefined;
  if (a.has('shared') || b.has('shared')) return 'shared build or CI files';
  for (const x of a)
    for (const y of b)
      if (x === y || deps.get(x)?.has(y) === true || deps.get(y)?.has(x) === true)
        return x === y ? x : `${x} and ${y}`;
  return undefined;
}
