/**
 * Version and build number of a store build (T-939 design D3). Both come from the release tag
 * `mobile-v<major>.<minor>.<patch>+<n>`: nothing in the code is bumped for a release. The build
 * number (Android `versionCode`, iOS `CFBundleVersion`) is `M*1000000 + m*10000 + p*100 + n`, so it
 * rises with every version and with every retry `n` of the same version, as both stores require.
 *
 * The release workflow turns the tag into `APP_VERSION` and `APP_BUILD_NUMBER` with
 * `releaseFromTag`; `app.config.ts` reads them back with `releaseFromEnv`, which checks that they
 * agree. The prod variant must have both; dev must have neither, so a dev build can never pass for
 * a store build. Staging may have both or neither.
 */
import { type Variant, VariantConfigError } from './variants.ts';

export const RELEASE_TAG_PREFIX = 'mobile-v';

/** `mobile-v1.4.2+3`: no leading zeros, minor and patch at most 99, n from 1 to 99. */
const TAG = /^mobile-v(0|[1-9]\d{0,2})\.(0|[1-9]\d?)\.(0|[1-9]\d?)\+([1-9]\d?)$/;
const VERSION = /^(0|[1-9]\d{0,2})\.(0|[1-9]\d?)\.(0|[1-9]\d?)$/;

/** Play's ceiling for versionCode. */
export const MAX_BUILD_NUMBER = 2_100_000_000;

/** What a dev or unversioned staging build reports. Never uploaded: the stores refuse 0.0.x. */
export const UNRELEASED = { version: '0.0.1', buildNumber: 1 } as const;

export interface Release {
  readonly version: string;
  readonly buildNumber: number;
}

function parts(version: string): readonly [number, number, number] {
  const m = VERSION.exec(version);
  if (m === null)
    throw new VariantConfigError(
      'APP_VERSION must be major.minor.patch, minor and patch below 100',
    );
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** The build number for a version and retry `n` (1 to 99). */
export function buildNumberFor(version: string, n: number): number {
  const [major, minor, patch] = parts(version);
  if (!Number.isInteger(n) || n < 1 || n > 99)
    throw new VariantConfigError('the build counter must be from 1 to 99');
  const build = major * 1_000_000 + minor * 10_000 + patch * 100 + n;
  if (build > MAX_BUILD_NUMBER)
    throw new VariantConfigError('the version is too high for the stores');
  return build;
}

/** Parses a release tag; anything else, including a branch name, is refused. */
export function releaseFromTag(tag: string): Release {
  const m = TAG.exec(tag);
  if (m === null)
    throw new VariantConfigError(
      `a release tag looks like ${RELEASE_TAG_PREFIX}1.4.2+3 (no leading zeros, n from 1 to 99)`,
    );
  const version = `${m[1]}.${m[2]}.${m[3]}`;
  return { version, buildNumber: buildNumberFor(version, Number(m[4])) };
}

/** Reads `APP_VERSION` and `APP_BUILD_NUMBER` for one variant and checks that they agree. */
export function releaseFromEnv(
  variant: Variant,
  env: Readonly<Record<string, string | undefined>>,
): Release {
  const version = env['APP_VERSION'] ?? '';
  const build = env['APP_BUILD_NUMBER'] ?? '';
  if (version === '' && build === '') {
    if (variant === 'prod')
      throw new VariantConfigError(
        'APP_VERSION and APP_BUILD_NUMBER are required for the prod variant; they come from the release tag',
      );
    return UNRELEASED;
  }
  if (variant === 'dev')
    throw new VariantConfigError(
      'a dev build has no store version: unset APP_VERSION and APP_BUILD_NUMBER',
    );
  if (version === '' || build === '')
    throw new VariantConfigError('APP_VERSION and APP_BUILD_NUMBER are set together or not at all');
  if (!/^[1-9]\d*$/.test(build))
    throw new VariantConfigError('APP_BUILD_NUMBER must be a whole number');
  const buildNumber = Number(build);
  const base = buildNumberFor(version, 1) - 1;
  const n = buildNumber - base;
  if (n < 1 || n > 99)
    throw new VariantConfigError(
      `APP_BUILD_NUMBER ${build} does not belong to version ${version} (expected ${String(base + 1)} to ${String(base + 99)})`,
    );
  return { version, buildNumber };
}

/** The build id a dev or test build reports: no commit was stamped (T-936 section 3). */
export const UNSTAMPED_BUILD_ID = '000000000000';

/**
 * The build id the T-936 events carry: the commit's 12-character short sha, so a crash can be
 * symbolicated against that build's maps. `EXPO_PUBLIC_BUILD_ID` wins when set; in GitHub Actions
 * `GITHUB_SHA` is always there, so every release build is stamped. A local build reports the
 * unstamped id, which no symbols bucket holds. A malformed value does not configure.
 */
export function buildIdFromEnv(env: Readonly<Record<string, string | undefined>>): string {
  const raw = env['EXPO_PUBLIC_BUILD_ID'] ?? env['GITHUB_SHA']?.slice(0, 12) ?? '';
  if (/^[0-9a-f]{12}$/u.test(raw)) return raw;
  if (raw !== '')
    throw new VariantConfigError('EXPO_PUBLIC_BUILD_ID must be 12 lowercase hex characters');
  return UNSTAMPED_BUILD_ID;
}
