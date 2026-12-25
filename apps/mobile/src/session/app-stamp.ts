/**
 * The phone's identity on every call to the API (T-914): its build version and platform, as
 * `x-autopilot-app-version` and `x-autopilot-app-platform`. The server refuses a build below the
 * minimum an operator set with 426, on API calls, the pairing exchange and the token refresh.
 *
 * One wrapper around the session's `fetch` covers all three, so no caller can forget the headers.
 * They go only to the API's own origin. A 426 tells `onUpdateRequired` (the full-screen update
 * page); it changes nothing else, and it is never retried, because only a new build can fix it.
 */
import {
  EXTENSION_VERSION_RE,
  MOBILE_PLATFORM_HEADER,
  MOBILE_VERSION_HEADER,
} from '@autopilot/contracts';
import type { SessionConfig, SessionPorts } from './ports';

const UPGRADE_REQUIRED = 426;

function toOrigin(url: string | URL | Request): string | null {
  const raw = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

export function stampApp(ports: SessionPorts, config: SessionConfig): SessionPorts {
  const version =
    config.appVersion !== undefined && EXTENSION_VERSION_RE.test(config.appVersion)
      ? config.appVersion
      : undefined;
  return {
    ...ports,
    fetch: async (url, init) => {
      if (toOrigin(url) !== config.apiOrigin) return ports.fetch(url, init);
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((v, k) => {
        headers[k] = v;
      });
      if (version !== undefined) headers[MOBILE_VERSION_HEADER] = version;
      if (config.platform !== undefined) headers[MOBILE_PLATFORM_HEADER] = config.platform;
      const res = await ports.fetch(url, { ...init, headers });
      if (res.status === UPGRADE_REQUIRED) ports.onUpdateRequired?.();
      return res;
    },
  };
}
