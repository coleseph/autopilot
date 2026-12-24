import { readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkDependencies,
  checkReactPins,
  checkSingleReact,
  type Allowlist,
  type PackageJson,
} from './mobile-deps.ts';

const pkg = JSON.parse(readFileSync('apps/mobile/package.json', 'utf8')) as PackageJson;
const allow = JSON.parse(readFileSync('apps/mobile/deps-allowlist.json', 'utf8')) as Allowlist;

/** The directory each package's own `react` resolves to, as Metro would find it. */
function reactResolutions(): Record<string, string> {
  const fromApp = createRequire(join(process.cwd(), 'apps/mobile/package.json'));
  const out: Record<string, string> = {
    'apps/mobile': dirname(realpathSync(fromApp.resolve('react/package.json'))),
  };
  for (const dep of ['react-native', 'expo-router', '@testing-library/react-native']) {
    const dir = dirname(realpathSync(fromApp.resolve(`${dep}/package.json`)));
    const req = createRequire(join(dir, 'package.json'));
    out[dep] = dirname(realpathSync(req.resolve('react/package.json')));
  }
  return out;
}

describe('apps/mobile dependency guard (T-903)', () => {
  it('every dependency is on the allowlist with a reason, and nothing listed is unused', () => {
    expect(checkDependencies(pkg, allow)).toEqual([]);
  });

  it('pins react and react-native to exact versions', () => {
    expect(checkReactPins(pkg)).toEqual([]);
  });

  it('the app, react-native, expo-router and the test library resolve one React', () => {
    expect(checkSingleReact(reactResolutions())).toEqual([]);
  });

  it('fails on a planted dependency, workspace package, loose pin and second React', () => {
    const planted: PackageJson = {
      dependencies: { ...pkg.dependencies, 'left-pad': '^1.0.0', '@autopilot/db': 'workspace:*' },
      devDependencies: pkg.devDependencies ?? {},
    };
    const problems = checkDependencies(planted, allow);
    expect(problems.some((p) => p.includes('left-pad'))).toBe(true);
    expect(problems.some((p) => p.includes('@autopilot/db'))).toBe(true);
    expect(checkDependencies({ dependencies: {} }, allow).length).toBeGreaterThan(0);
    expect(
      checkReactPins({ dependencies: { react: '^19.3.0', 'react-native': '0.88.2' } }),
    ).toEqual(['react must be pinned to an exact version in apps/mobile']);
    expect(checkSingleReact({ app: '/a/react', native: '/b/react' })).toHaveLength(1);
  });
});
