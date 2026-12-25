/**
 * Minimum phone-app version (T-914, docs/runbooks/incident-response.md). A bad mobile build cannot
 * be recalled from a phone, only refused. An operator sets `mobile.min_version.<platform>` with
 * `pnpm ops:switch mobile-min-version <ios|android> <v>`; from then on every call from that
 * platform below the minimum, or without a version, is refused with 426 `upgrade_required`: API
 * calls made with a phone token, the pairing-code exchange and the token refresh.
 *
 * Same rules as the extension's gate (extension-version.ts): the minimums are read through a
 * short cache, so a change takes effect within `ttlMs` on every API task; a read error keeps the
 * last known value; with none known yet, calls are refused as unavailable (fail closed).
 *
 * Once either platform has a minimum, a call that names no known platform is refused too: the
 * server cannot tell which minimum applies, and a real build always sends both headers.
 */
import {
  AppError,
  compareExtensionVersions,
  EXTENSION_VERSION_RE,
  isMobilePlatform,
  MOBILE_PLATFORM_HEADER,
  MOBILE_VERSION_HEADER,
  type MobilePlatform,
} from '@autopilot/contracts';

export type MobileMinVersions = Readonly<Record<MobilePlatform, string | null>>;

export interface MobileVersionGate {
  /** Throws `upgrade_required` when a minimum is set and the request's version is below it. */
  check(headers: Readonly<Record<string, string | string[] | undefined>>): Promise<void>;
}

export const MOBILE_MIN_VERSION_CACHE_MS = 15_000;

const first = (v: string | string[] | undefined): string | undefined =>
  Array.isArray(v) ? v[0] : v;

export function createMobileVersionGate(
  load: () => Promise<MobileMinVersions>,
  opts: { readonly ttlMs?: number; readonly now?: () => number } = {},
): MobileVersionGate {
  const ttl = opts.ttlMs ?? MOBILE_MIN_VERSION_CACHE_MS;
  const now = opts.now ?? (() => Date.now());
  let cached: { readonly mins: MobileMinVersions; readonly at: number } | null = null;

  const minimums = async (): Promise<MobileMinVersions> => {
    if (cached !== null && now() - cached.at < ttl) return cached.mins;
    try {
      cached = { mins: await load(), at: now() };
    } catch {
      if (cached === null) throw new AppError('unavailable', 'Service unavailable');
      // Keep serving the last known minimums, and try the store again on the next call.
    }
    return cached.mins;
  };

  return {
    async check(headers) {
      const mins = await minimums();
      if (mins.ios === null && mins.android === null) return;
      const platform = first(headers[MOBILE_PLATFORM_HEADER]);
      const version = first(headers[MOBILE_VERSION_HEADER]);
      const refuse = () => new AppError('upgrade_required', 'Update the Autopilot app to continue');
      if (!isMobilePlatform(platform)) throw refuse();
      const min = mins[platform];
      if (min === null) return;
      if (
        version === undefined ||
        !EXTENSION_VERSION_RE.test(version) ||
        compareExtensionVersions(version, min) < 0
      )
        throw refuse();
    },
  };
}

/** No minimum: the gate every deployment starts with until one is wired. */
export const OPEN_MOBILE_GATE: MobileVersionGate = { check: () => Promise.resolve() };
