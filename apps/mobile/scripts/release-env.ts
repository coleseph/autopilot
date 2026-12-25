/**
 * Prints the store version and build number for a release tag as `KEY=value` lines, for
 * `$GITHUB_OUTPUT` and `$GITHUB_ENV` in mobile-release.yml (T-939 D3). Exits 1, printing why, for
 * anything that is not exactly a release tag.
 *
 *   node --experimental-strip-types apps/mobile/scripts/release-env.ts mobile-v1.4.2+3
 */
import { releaseFromTag } from '../src/config/release.ts';

/** The app's tsconfig has no Node types, so this names the little of `process` the script uses. */
interface NodeProcess {
  readonly argv: readonly string[];
  readonly stdout: { write(s: string): boolean };
  readonly stderr: { write(s: string): boolean };
  exitCode?: number;
}
const proc = (globalThis as unknown as { process: NodeProcess }).process;

const tag = proc.argv[2] ?? '';
try {
  const r = releaseFromTag(tag);
  proc.stdout.write(`APP_VERSION=${r.version}\nAPP_BUILD_NUMBER=${String(r.buildNumber)}\n`);
} catch (e) {
  proc.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  proc.exitCode = 1;
}
