/**
 * Build variants (T-903, MD-12). Each variant has its own app id and API origin, fixed when the
 * app is built. Nothing at run time can point the prod variant at another origin: the origin is
 * read once from the bundled app config and there is no setting, link or debug menu that changes
 * it. The dev and staging origins come from the build environment so a developer can aim a dev
 * build at a local or preview API; the prod origin must be set at build time and must be https.
 */
import { androidPathData, APP_LINK_PATHS } from '@autopilot/app-client/app-links';

export const VARIANTS = ['dev', 'staging', 'prod', 'e2e'] as const;
export type Variant = (typeof VARIANTS)[number];

/** Reverse-DNS base for the app ids. Placeholder until the store accounts exist (T-939). */
export const APP_ID_BASE = 'com.autopilotjobs.app';

export interface VariantConfig {
  readonly variant: Variant;
  readonly name: string;
  readonly appId: string;
  readonly scheme: string;
  readonly apiOrigin: string;
  /** Serves /m/pair and the claimed return link `${webOrigin}/m/callback` (T-910 section 2). */
  readonly webOrigin: string;
}

const NAME: Record<Variant, string> = {
  dev: 'Autopilot (dev)',
  staging: 'Autopilot (staging)',
  prod: 'Autopilot',
  e2e: 'Autopilot (e2e)',
};

const SUFFIX: Record<Variant, string> = { dev: '.dev', staging: '.staging', prod: '', e2e: '.e2e' };

/** Local development default: the API's dev port. Only the dev variant may use it. */
export const DEV_DEFAULT_API_ORIGIN = 'http://localhost:8080';
/** The web app's dev port (`next dev`). */
export const DEV_DEFAULT_WEB_ORIGIN = 'http://localhost:3000';

/** The path the app claims as its sign-in return link; it must be on MOBILE_REDIRECT_URIS (T-902). */
export const RETURN_PATH = '/m/callback';
/**
 * The path Gmail connect returns to (T-926). The web claims it in its association files whenever app
 * links are on (apps/web/src/lib/mobile-association.ts); it carries a one-time nonce, never a Google value.
 */
export const GMAIL_RETURN_PATH = '/m/gmail-return';

export class VariantConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VariantConfigError';
  }
}

export function parseVariant(value: string | undefined): Variant {
  const v = value ?? 'dev';
  if ((VARIANTS as readonly string[]).includes(v)) return v as Variant;
  throw new VariantConfigError(`APP_VARIANT must be one of ${VARIANTS.join(', ')}`);
}

/** An origin is scheme://host[:port] with no path, query or credentials. */
export function normaliseOrigin(raw: string, allowHttp: boolean, what = 'API origin'): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new VariantConfigError(`${what} is not a URL`);
  }
  if (u.protocol !== 'https:' && !(allowHttp && u.protocol === 'http:'))
    throw new VariantConfigError(allowHttp ? `${what} must be http(s)` : `${what} must be https`);
  if (u.username !== '' || u.password !== '')
    throw new VariantConfigError(`${what} must not carry credentials`);
  if ((u.pathname !== '/' && u.pathname !== '') || u.search !== '' || u.hash !== '')
    throw new VariantConfigError(`${what} must be an origin only`);
  return u.origin;
}

/**
 * The e2e variant (T-908) talks to the fake API on the host machine: loopback, `localhost`, or the
 * Android emulator's alias for the host (10.0.2.2), over plain http. Nothing else is accepted, so an
 * e2e build can never be aimed at a real API.
 */
export const E2E_HOSTS = ['127.0.0.1', 'localhost', '10.0.2.2'] as const;

/** True for an origin the e2e variant may use: on the host machine only, http or https. */
export function isE2eOrigin(origin: string): boolean {
  try {
    const u = new URL(origin);
    return (
      (u.protocol === 'http:' || u.protocol === 'https:') &&
      (E2E_HOSTS as readonly string[]).includes(u.hostname)
    );
  } catch {
    return false;
  }
}

function e2eOrigin(origin: string | undefined, key: string, what: string): string {
  if (origin === undefined || origin === '')
    throw new VariantConfigError(`${key} is required for the e2e variant`);
  const normalised = normaliseOrigin(origin, true, what);
  if (!(E2E_HOSTS as readonly string[]).includes(new URL(normalised).hostname))
    throw new VariantConfigError(`${what} for the e2e variant must be on the host machine`);
  return normalised;
}

function originFor(
  variant: Variant,
  env: Readonly<Record<string, string | undefined>>,
  key: 'API_ORIGIN' | 'WEB_ORIGIN',
  devDefault: string,
): string {
  const what = key === 'API_ORIGIN' ? 'API origin' : 'web origin';
  const origin = env[key];
  if (variant === 'dev') return normaliseOrigin(origin ?? devDefault, true, what);
  if (variant === 'e2e') return e2eOrigin(origin, key, what);
  if (origin === undefined || origin === '')
    throw new VariantConfigError(`${key} is required for the ${variant} variant`);
  return normaliseOrigin(origin, false, what);
}

/**
 * Resolves one variant from the build environment. `env.APP_VARIANT` picks it, and
 * `env.API_ORIGIN` and `env.WEB_ORIGIN` set its origins. Staging and prod require https origins
 * and have no default; dev falls back to the local API and web app.
 */
export function resolveVariant(env: Readonly<Record<string, string | undefined>>): VariantConfig {
  const variant = parseVariant(env['APP_VARIANT']);
  if (env['EXPO_PUBLIC_FAKE_API'] === '1' && (variant === 'prod' || variant === 'staging'))
    throw new VariantConfigError(
      `EXPO_PUBLIC_FAKE_API=1 would put the fake API's credential in a ${variant} build`,
    );
  const apiOrigin = originFor(variant, env, 'API_ORIGIN', DEV_DEFAULT_API_ORIGIN);
  const webOrigin = originFor(variant, env, 'WEB_ORIGIN', DEV_DEFAULT_WEB_ORIGIN);
  const appId = `${APP_ID_BASE}${SUFFIX[variant]}`;
  return { variant, name: NAME[variant], appId, scheme: appId, apiOrigin, webOrigin };
}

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

/**
 * The native claims for the return link (T-910 section 2): an iOS associated domain and an
 * Android App Link for exactly RETURN_PATH and GMAIL_RETURN_PATH on the web host. A dev build on plain http claims
 * nothing, because neither platform verifies an http link.
 */
export function returnLinkClaims(webOrigin: string): {
  readonly associatedDomains: readonly string[];
  readonly intentFilters: readonly {
    readonly action: 'VIEW';
    readonly autoVerify: true;
    readonly data: readonly { scheme: 'https'; host: string; path: string }[];
    readonly category: readonly ['BROWSABLE', 'DEFAULT'];
  }[];
} {
  const u = new URL(webOrigin);
  if (u.protocol !== 'https:') return { associatedDomains: [], intentFilters: [] };
  return {
    associatedDomains: [`applinks:${u.host}`],
    intentFilters: [
      {
        action: 'VIEW',
        autoVerify: true,
        data: [
          { scheme: 'https', host: u.host, path: RETURN_PATH },
          { scheme: 'https', host: u.host, path: GMAIL_RETURN_PATH },
        ],
        category: ['BROWSABLE', 'DEFAULT'],
      },
    ],
  };
}
