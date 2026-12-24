/**
 * Guards for apps/mobile (T-903): its dependencies sit on an allowlist with a reason for each, and
 * the app resolves exactly one React. The checks are pure so the test can run them on planted
 * violations and prove they fail.
 */
export interface PackageJson {
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
}

export interface Allowlist {
  readonly dependencies: Readonly<Record<string, string>>;
  readonly devDependencies: Readonly<Record<string, string>>;
}

/** Workspace packages the app may depend on (also enforced on imports by .dependency-cruiser.cjs). */
export const ALLOWED_WORKSPACE = [
  '@autopilot/contracts',
  '@autopilot/core',
  '@autopilot/app-client',
];

export function checkDependencies(pkg: PackageJson, allow: Allowlist): string[] {
  const problems: string[] = [];
  for (const kind of ['dependencies', 'devDependencies'] as const) {
    const have = pkg[kind] ?? {};
    const listed = allow[kind];
    for (const [name, range] of Object.entries(have)) {
      const reason = listed[name];
      if (reason === undefined || reason.trim() === '')
        problems.push(`${kind}: ${name} is not on the apps/mobile allowlist (or has no reason)`);
      if (range.startsWith('workspace:') && !ALLOWED_WORKSPACE.includes(name))
        problems.push(`${kind}: workspace package ${name} may not be a mobile dependency`);
    }
    for (const name of Object.keys(listed))
      if (!(name in have)) problems.push(`${kind}: ${name} is on the allowlist but not used`);
  }
  return problems;
}

/** `react` and `react-native` are exact versions, so Metro cannot pick a second copy by range. */
export function checkReactPins(pkg: PackageJson): string[] {
  const out: string[] = [];
  for (const name of ['react', 'react-native']) {
    const range = pkg.dependencies?.[name];
    if (range === undefined || !/^\d+\.\d+\.\d+$/u.test(range))
      out.push(`${name} must be pinned to an exact version in apps/mobile`);
  }
  return out;
}

/** Every resolution of `react` seen from the app and its native modules must be one directory. */
export function checkSingleReact(resolutions: Readonly<Record<string, string>>): string[] {
  const dirs = new Set(Object.values(resolutions));
  if (dirs.size <= 1) return [];
  return [
    `more than one copy of react resolves in apps/mobile: ${[...dirs].join(', ')} (from ${Object.keys(resolutions).join(', ')})`,
  ];
}
