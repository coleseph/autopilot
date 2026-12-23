/**
 * One production build for every web e2e file (T-720 follow-up). Each per-screen file starts its
 * own `next start` servers from this build, so splitting `shell.test.ts` did not multiply builds.
 * The build is skipped when the run is filtered to files outside `apps/web/e2e` (for example
 * `vitest run --project e2e packages/ui`), where nothing would use it.
 */
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TestProject } from 'vitest/node';

export const WEB_E2E_DIST = '.next-e2e-shared';
const CWD = fileURLToPath(new URL('../..', import.meta.url));

declare module 'vitest' {
  export interface ProvidedContext {
    webE2eDist: string;
  }
}

/** True when the command line names test files and none of them is a web e2e file. */
function filteredAwayFromWeb(argv: readonly string[]): boolean {
  // Only a path-like argument is a file filter; `--project e2e` also leaves a bare `e2e` word.
  const filters = argv.slice(2).filter((a) => !a.startsWith('-') && /[/\\]|\.ts$/.test(a));
  return (
    filters.length > 0 && !filters.some((f) => f.includes('apps/web') || f.includes('web/e2e'))
  );
}

export default function setup(project: TestProject): () => void {
  project.provide('webE2eDist', WEB_E2E_DIST);
  const dist = join(CWD, WEB_E2E_DIST);
  if (!filteredAwayFromWeb(process.argv)) {
    rmSync(dist, { recursive: true, force: true });
    const build = spawnSync('pnpm', ['exec', 'next', 'build', '--webpack'], {
      cwd: CWD,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        NEXT_TELEMETRY_DISABLED: '1',
        NEXT_DIST_DIR: WEB_E2E_DIST,
        AUTOPILOT_E2E_BUILD: '1',
      },
      stdio: 'inherit',
    });
    if (build.status !== 0) throw new Error('next build failed');
  }
  return () => {
    rmSync(dist, { recursive: true, force: true });
  };
}
