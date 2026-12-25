import { describe, expect, it } from 'vitest';
import { mutatedPackages, packageAliases, workspaceAliases } from './aliases.ts';
import { MODULES } from './modules.ts';

const root = new URL('../..', import.meta.url).pathname;

describe('mutation sandbox aliases (T-816)', () => {
  it('names the packages a module mutates', () => {
    expect([
      ...mutatedPackages(['packages/ats-core/src/guard/**/*.ts', 'apps/api/src/a.ts']),
    ]).toEqual(['ats-core']);
  });

  it('aliases plain exports to the sandbox source', () => {
    const aliases = packageAliases(
      'ats-core',
      { name: '@x/ats', exports: { '.': './a.ts', './egress': './e.ts' } },
      '/r',
      true,
    );
    expect(aliases.map((a) => [a.find.source, a.replacement])).toEqual([
      ['^@x\\/ats$', '/r/packages/ats-core/a.ts'],
      ['^@x\\/ats\\/egress$', '/r/packages/ats-core/e.ts'],
    ]);
  });

  it('throws on a conditional or wildcard export of a mutated package, and skips it elsewhere', () => {
    const conditional = { name: '@x/c', exports: { '.': { import: './a.ts', types: './a.d.ts' } } };
    const wildcard = { name: '@x/w', exports: { './*': './src/*.ts' } };
    expect(() => packageAliases('c', conditional, '/r', true)).toThrow(/conditional or a wildcard/);
    expect(() => packageAliases('w', wildcard, '/r', true)).toThrow(/conditional or a wildcard/);
    expect(packageAliases('c', conditional, '/r', false)).toEqual([]);
    expect(packageAliases('w', wildcard, '/r', false)).toEqual([]);
  });

  it('builds for every module against the real workspace', () => {
    for (const mod of Object.values(MODULES))
      expect(() => workspaceAliases(root, mod.mutate)).not.toThrow();
  });
});
