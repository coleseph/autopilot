// T-893: the 7-day waiting period, held where a version enters the lockfile. Dependabot's cooldown
// becomes pnpm's minimum-release-age, which also refuses every younger version already in the
// lockfile: one hand update made each scheduled run fail for a week. So no pull request may add one.
// Only new name@version pairs are checked. A version with no known publish date fails.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const WAIT_DAYS = 7;

export interface Exception {
  package: string;
  reason: string;
  until: string;
}

/** Registry versions named under `packages:` of a pnpm lockfile, as `name@version`. */
export function lockedVersions(lockfile: string): Set<string> {
  const section = /^packages:$([\s\S]*?)(?=^\S|(?![\s\S]))/mu.exec(lockfile)?.[1] ?? '';
  const keys = section.matchAll(/^ {2}'?((?:@[^/\s]+\/)?[^@\s'/]+@\d[^(':\s]*)'?:/gmu);
  return new Set([...keys].map((m) => m[1] ?? ''));
}

type PublishTimes = (name: string) => Promise<Record<string, string>>;

/** One line for each version that the lockfile gained and that is too young to be there. */
export async function tooYoung(
  before: string,
  after: string,
  times: PublishTimes,
  exceptions: Exception[],
  now: Date,
): Promise<string[]> {
  const old = lockedVersions(before);
  const today = now.toISOString().slice(0, 10);
  const allowed = new Set(
    exceptions.filter((e) => e.reason && e.until >= today).map((e) => e.package),
  );
  const problems: string[] = [];
  for (const id of lockedVersions(after)) {
    if (old.has(id) || allowed.has(id)) continue;
    const at = id.lastIndexOf('@');
    const published = Date.parse((await times(id.slice(0, at)))[id.slice(at + 1)] ?? '');
    const days = (now.getTime() - published) / 86_400_000;
    if (!(days >= WAIT_DAYS))
      problems.push(
        Number.isNaN(days)
          ? `${id}: the registry gives no publish date`
          : `${id}: published ${days.toFixed(1)} days ago, the wait is ${String(WAIT_DAYS)}`,
      );
  }
  return problems;
}

// The name is from the pull request's lockfile: only a package name may become part of the address.
const PACKAGE_NAME = /^(?:@[\w~-][\w.~-]*\/)?[\w~-][\w.~-]*$/u;

export function registryUrl(name: string): string {
  if (!PACKAGE_NAME.test(name)) throw new Error(`not a package name: ${name}`);
  return `https://registry.npmjs.org/${name.split('/').map(encodeURIComponent).join('%2f')}`;
}

const registry: PublishTimes = async (name) => {
  const res = await fetch(registryUrl(name));
  if (!res.ok) throw new Error(`registry answered ${String(res.status)} for ${name}`);
  return ((await res.json()) as { time?: Record<string, string> }).time ?? {};
};

async function main(base: string | undefined): Promise<void> {
  // No base: a run on main that someone started. What is there was checked on its pull request.
  if (!base || /^0+$/u.test(base)) {
    console.log('lockfile age: no base commit, nothing to compare');
    return;
  }
  const before = execFileSync('git', ['show', `${base}:pnpm-lock.yaml`], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const exceptions = JSON.parse(
    readFileSync('tools/ci/lockfile-age-exceptions.json', 'utf8'),
  ) as Exception[];
  const problems = await tooYoung(
    before,
    readFileSync('pnpm-lock.yaml', 'utf8'),
    registry,
    exceptions,
    new Date(),
  );
  if (problems.length === 0) return;
  console.error(problems.join('\n'));
  console.error(
    'Wait, pick an older version, or for a security fix add the version to tools/ci/lockfile-age-exceptions.json with a reason and an end date.',
  );
  process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main(process.argv[2]);
