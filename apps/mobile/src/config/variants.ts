/**
 * Build variants (T-903, MD-12). Each variant has its own app id and API origin, fixed when the
 * app is built. Nothing at run time can point the prod variant at another origin: the origin is
 * read once from the bundled app config and there is no setting, link or debug menu that changes
 * it. The dev and staging origins come from the build environment so a developer can aim a dev
 * build at a local or preview API; the prod origin must be set at build time and must be https.
 */
export const VARIANTS = ['dev', 'staging', 'prod'] as const;
export type Variant = (typeof VARIANTS)[number];

/** Reverse-DNS base for the app ids. Placeholder until the store accounts exist (T-939). */
export const APP_ID_BASE = 'com.autopilotjobs.app';

export interface VariantConfig {
  readonly variant: Variant;
  readonly name: string;
  readonly appId: string;
  readonly scheme: string;
  readonly apiOrigin: string;
}

const NAME: Record<Variant, string> = {
  dev: 'Autopilot (dev)',
  staging: 'Autopilot (staging)',
  prod: 'Autopilot',
};

const SUFFIX: Record<Variant, string> = { dev: '.dev', staging: '.staging', prod: '' };

/** Local development default: the API's dev port. Only the dev variant may use it. */
export const DEV_DEFAULT_API_ORIGIN = 'http://localhost:8080';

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
export function normaliseOrigin(raw: string, allowHttp: boolean): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new VariantConfigError('API origin is not a URL');
  }
  if (u.protocol !== 'https:' && !(allowHttp && u.protocol === 'http:'))
    throw new VariantConfigError(
      allowHttp ? 'API origin must be http(s)' : 'API origin must be https',
    );
  if (u.username !== '' || u.password !== '')
    throw new VariantConfigError('API origin must not carry credentials');
  if ((u.pathname !== '/' && u.pathname !== '') || u.search !== '' || u.hash !== '')
    throw new VariantConfigError('API origin must be an origin only');
  return u.origin;
}

/**
 * Resolves one variant from the build environment. `env.APP_VARIANT` picks it and
 * `env.API_ORIGIN` sets its origin. Prod requires an https origin and has no default; dev falls
 * back to the local API; staging requires an origin and allows https only.
 */
export function resolveVariant(env: Readonly<Record<string, string | undefined>>): VariantConfig {
  const variant = parseVariant(env['APP_VARIANT']);
  const origin = env['API_ORIGIN'];
  let apiOrigin: string;
  if (variant === 'dev') {
    apiOrigin = normaliseOrigin(origin ?? DEV_DEFAULT_API_ORIGIN, true);
  } else {
    if (origin === undefined || origin === '')
      throw new VariantConfigError(`API_ORIGIN is required for the ${variant} variant`);
    apiOrigin = normaliseOrigin(origin, false);
  }
  const appId = `${APP_ID_BASE}${SUFFIX[variant]}`;
  return { variant, name: NAME[variant], appId, scheme: appId, apiOrigin };
}
