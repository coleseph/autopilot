/**
 * Minimum browser-extension version (T-510 CO-8, docs/runbooks/incident-response.md). During an
 * incident an operator sets `extension.min_version` (`pnpm ops:switch min-version <v>`); from then
 * on every extension call below it, or without a version, is refused with 426 `upgrade_required`:
 * API calls made with an extension token, the pairing-code exchange and the token refresh.
 *
 * The minimum is read through a short cache, so a change takes effect within `ttlMs` on every API
 * task. A read error keeps the last known value; with none known yet, extension calls are refused
 * as unavailable (fail closed) rather than let through unchecked.
 */
import {
  AppError,
  compareExtensionVersions,
  EXTENSION_VERSION_HEADER,
  EXTENSION_VERSION_RE,
} from '@autopilot/contracts';

export interface ExtensionVersionGate {
  /** Throws `upgrade_required` when a minimum is set and the request's version is below it. */
  check(headers: Readonly<Record<string, string | string[] | undefined>>): Promise<void>;
}

export const MIN_VERSION_CACHE_MS = 15_000;

export function createExtensionVersionGate(
  load: () => Promise<string | null>,
  opts: { readonly ttlMs?: number; readonly now?: () => number } = {},
): ExtensionVersionGate {
  const ttl = opts.ttlMs ?? MIN_VERSION_CACHE_MS;
  const now = opts.now ?? (() => Date.now());
  let cached: { readonly min: string | null; readonly at: number } | null = null;

  const minVersion = async (): Promise<string | null> => {
    if (cached !== null && now() - cached.at < ttl) return cached.min;
    try {
      cached = { min: await load(), at: now() };
    } catch {
      if (cached === null) throw new AppError('unavailable', 'Service unavailable');
      // Keep serving the last known minimum, and try the store again on the next call.
    }
    return cached.min;
  };

  return {
    async check(headers) {
      const min = await minVersion();
      if (min === null) return;
      const raw = headers[EXTENSION_VERSION_HEADER];
      const version = Array.isArray(raw) ? raw[0] : raw;
      if (
        version === undefined ||
        !EXTENSION_VERSION_RE.test(version) ||
        compareExtensionVersions(version, min) < 0
      )
        throw new AppError('upgrade_required', 'Update the Autopilot extension to continue');
    },
  };
}

/** No minimum: the gate every deployment starts with until one is wired. */
export const OPEN_EXTENSION_GATE: ExtensionVersionGate = { check: () => Promise.resolve() };
