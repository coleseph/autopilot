import { androidPathData, APP_LINK_PATHS } from '@autopilot/app-client/app-links';
import type { Variant } from './variants';

// Not in variants.ts: that file is imported by the release-tag check, which runs before any
// dependency is installed (mobile-build.yml), so it must import no package.

/**
 * The screens the app opens from email and the web (T-915 part 2): Android intent filters for the
 * paths in APP_LINK_PATHS, next to the return link's. iOS needs no entry beyond the associated
 * domain; the web's association file lists the paths. An e2e build claims the fake host over plain
 * http without verification (nothing can verify it), so a Maestro `openLink` reaches the app.
 */
export function appLinkFilters(webOrigin: string, variant: Variant): AppLinkFilter[] {
  const u = new URL(webOrigin);
  const e2e = variant === 'e2e' && u.protocol === 'http:';
  if (u.protocol !== 'https:' && !e2e) return [];
  const port = u.port === '' ? {} : { port: u.port };
  return [
    {
      action: 'VIEW',
      ...(e2e ? {} : { autoVerify: true as const }),
      data: APP_LINK_PATHS.map((p) => ({
        scheme: e2e ? 'http' : 'https',
        host: u.hostname,
        ...port,
        ...androidPathData(p),
      })),
      category: ['BROWSABLE', 'DEFAULT'],
    },
  ];
}

export interface AppLinkFilter {
  readonly action: 'VIEW';
  readonly autoVerify?: true;
  readonly data: readonly Record<string, string>[];
  readonly category: readonly ['BROWSABLE', 'DEFAULT'];
}
