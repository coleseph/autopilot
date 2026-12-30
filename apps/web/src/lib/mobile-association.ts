/**
 * The app-link association files (T-902): `/.well-known/apple-app-site-association` and
 * `/.well-known/assetlinks.json`. They tell iOS and Android that the Autopilot app of this
 * environment may open this host's claimed return paths and the screen paths in APP_LINK_PATHS
 * (T-915), and nothing else.
 *
 * The claimed paths are exactly the paths of `MOBILE_REDIRECT_URIS` (the same list the API checks),
 * so the hand-off pages themselves (/m/pair, /m/step-up, /m/gmail-start) are never claimed and
 * always open in the browser. The one addition is the Gmail return (T-926). The app id comes from the environment: the base below plus `.dev` or `.staging`,
 * matching apps/mobile/src/config/variants.ts (pinned by a test). With no team id or no
 * certificate fingerprint configured, the file is not served (404) and app links are off.
 */
import { APP_LINK_EXCLUDES, APP_LINK_PATHS } from '@autopilot/app-client/app-links';
import { mobileRedirectAllowlist } from './mobile-redirects.js';

/** Must equal APP_ID_BASE in apps/mobile/src/config/variants.ts (placeholder until T-939). */
export const MOBILE_APP_ID_BASE = 'com.autopilotjobs.app';

const SUFFIX: Readonly<Record<string, string>> = {
  dev: '.dev',
  test: '.dev',
  staging: '.staging',
  prod: '',
};
/** An Apple team id: ten upper-case letters or digits. */
const TEAM_ID = /^[A-Z0-9]{10}$/;
/** A SHA-256 signing certificate fingerprint, as Play Console shows it. */
const FINGERPRINT = /^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/;
/** AASA components treat `*` and `?` as wildcards; a claimed path must be exact. */
const EXACT_PATH = /^\/[A-Za-z0-9/_.-]*$/;

export interface AssociationEnv {
  readonly AUTOPILOT_ENV?: string | undefined;
  readonly MOBILE_REDIRECT_URIS?: string | undefined;
  readonly MOBILE_IOS_TEAM_ID?: string | undefined;
  readonly MOBILE_ANDROID_CERT_SHA256?: string | undefined;
}

/** The four settings these files read, from this process's environment. */
export function associationEnv(env: Readonly<Record<string, string | undefined>>): AssociationEnv {
  return {
    AUTOPILOT_ENV: env.AUTOPILOT_ENV,
    MOBILE_REDIRECT_URIS: env.MOBILE_REDIRECT_URIS,
    MOBILE_IOS_TEAM_ID: env.MOBILE_IOS_TEAM_ID,
    MOBILE_ANDROID_CERT_SHA256: env.MOBILE_ANDROID_CERT_SHA256,
  };
}

/** The app id of this environment's build, or null for an unknown environment. */
export function mobileAppId(env: AssociationEnv): string | null {
  const suffix = SUFFIX[env.AUTOPILOT_ENV ?? 'dev'];
  return suffix === undefined ? null : `${MOBILE_APP_ID_BASE}${suffix}`;
}

/**
 * Where Gmail connect returns to the app (T-926). It carries only a one-time nonce, so unlike the
 * sign-in return it is not a redirect target the API checks; it is claimed whenever app links are on.
 * Must equal GMAIL_RETURN_PATH in apps/mobile/src/config/variants.ts (pinned by a test).
 */
export const MOBILE_GMAIL_RETURN_PATH = '/m/gmail-return';

/** The exact paths the app may claim on this host: the redirect allowlist's, plus the Gmail return. */
export function claimedPaths(env: AssociationEnv): string[] {
  const paths = [...mobileRedirectAllowlist(env.MOBILE_REDIRECT_URIS)].map(
    (u) => new URL(u).pathname,
  );
  const exact = [...new Set(paths.filter((p) => EXACT_PATH.test(p) && p !== '/'))];
  return (exact.length === 0 ? exact : [...exact, MOBILE_GMAIL_RETURN_PATH]).sort();
}

export function appleAppSiteAssociation(env: AssociationEnv): object | null {
  const appId = mobileAppId(env);
  const team = env.MOBILE_IOS_TEAM_ID?.trim();
  const paths = claimedPaths(env);
  if (appId === null || team === undefined || !TEAM_ID.test(team) || paths.length === 0)
    return null;
  return {
    applinks: {
      details: [
        {
          appIDs: [`${team}.${appId}`],
          // First match wins: the return links, then what must stay in the browser, then the
          // screens the app opens (T-915).
          components: [
            ...paths.map((p) => ({ '/': p, comment: 'Return to the app after a hand-off' })),
            ...APP_LINK_EXCLUDES.map((p) => ({
              '/': p,
              exclude: true,
              comment: 'Stays in the browser',
            })),
            ...APP_LINK_PATHS.map((p) => ({ '/': p, comment: 'Opens the same screen in the app' })),
          ],
        },
      ],
    },
  };
}

export function assetLinks(env: AssociationEnv): object[] | null {
  const appId = mobileAppId(env);
  const prints = (env.MOBILE_ANDROID_CERT_SHA256 ?? '')
    .split(',')
    .map((f) => f.trim().toUpperCase())
    .filter((f) => FINGERPRINT.test(f));
  if (appId === null || prints.length === 0 || claimedPaths(env).length === 0) return null;
  return [
    {
      relation: ['delegate_permission/common.handle_all_urls'],
      target: { namespace: 'android_app', package_name: appId, sha256_cert_fingerprints: prints },
    },
  ];
}

/** Served as JSON, never cached for long and never redirected (Apple's CDN fetches it directly). */
export function associationResponse(body: object | null): Response {
  if (body === null)
    return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=300' },
  });
}
