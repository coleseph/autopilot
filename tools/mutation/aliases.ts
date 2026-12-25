import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Alias {
  readonly find: RegExp;
  readonly replacement: string;
}

type Exports = Record<string, unknown> | string;

function escape(spec: string): string {
  return spec.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

/** The packages/<dir> names a module's mutate globs reach into. */
export function mutatedPackages(mutate: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const glob of mutate) {
    const m = /^packages\/([^/]+)\//.exec(glob);
    if (m?.[1]) out.add(m[1]);
  }
  return out;
}

/**
 * Aliases for one package's exports. A conditional ({ import, types }) or wildcard export cannot be
 * aliased to one file; when the package holds mutated source that would quietly test the unmutated
 * original, so it throws (T-816 review). Other packages skip such entries.
 */
export function packageAliases(
  dir: string,
  pkg: { name?: string; exports?: Exports },
  root: string,
  mutated: boolean,
): Alias[] {
  if (!pkg.name || pkg.exports === undefined) return [];
  const exports = typeof pkg.exports === 'string' ? { '.': pkg.exports } : pkg.exports;
  const out: Alias[] = [];
  for (const [sub, target] of Object.entries(exports)) {
    if (typeof target !== 'string' || sub.includes('*')) {
      if (mutated) {
        throw new Error(
          `${pkg.name} export "${sub}" is conditional or a wildcard, so the mutation run cannot alias it to the sandbox; give it a plain file target`,
        );
      }
      continue;
    }
    const spec = sub === '.' ? pkg.name : `${pkg.name}/${sub.replace(/^\.\//, '')}`;
    out.push({
      find: new RegExp(`^${escape(spec)}$`),
      replacement: join(root, 'packages', dir, target),
    });
  }
  return out;
}

/**
 * Stryker runs in a sandbox copy of the repo but links node_modules to the original, so a test that
 * imports a mutated file through its package name (`@autopilot/ats-core/egress`) would load the
 * original, unmutated file. Every workspace package export is aliased to the sandbox's own source.
 */
export function workspaceAliases(root: string, mutate: readonly string[]): Alias[] {
  const mutated = mutatedPackages(mutate);
  const out: Alias[] = [];
  for (const dir of readdirSync(join(root, 'packages'))) {
    let pkg: { name?: string; exports?: Exports };
    try {
      pkg = JSON.parse(
        readFileSync(join(root, 'packages', dir, 'package.json'), 'utf8'),
      ) as typeof pkg;
    } catch {
      continue;
    }
    out.push(...packageAliases(dir, pkg, root, mutated.has(dir)));
  }
  return out;
}
