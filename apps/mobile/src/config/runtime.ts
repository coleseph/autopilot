import Constants from 'expo-constants';
import { isExportDownloadUrl } from '@autopilot/app-client/privacy';
import { isE2eOrigin, parseVariant, type Variant } from './variants';

/** The build's variant and origins, read from the bundled app config and nowhere else. */
export interface RuntimeConfig {
  readonly variant: Variant;
  readonly apiOrigin: string;
  readonly webOrigin: string;
  /** The one host an export download link may point at (EXPORTS_DOWNLOAD_HOST at build time). */
  readonly exportsDownloadHost?: string;
}

export function readRuntimeConfig(extra: Record<string, unknown> | undefined): RuntimeConfig {
  const baked = extra?.['variant'];
  const parsed = typeof baked === 'string' && baked !== '' ? parseVariant(baked) : null;
  const apiOrigin = extra?.['apiOrigin'];
  if (typeof apiOrigin !== 'string' || apiOrigin === '')
    throw new Error('the app was built without an API origin');
  const webOrigin = extra?.['webOrigin'];
  if (typeof webOrigin !== 'string' || webOrigin === '')
    throw new Error('the app was built without a web origin');
  // The build-time default (dev) is for local runs only. At run time a missing variant fails
  // closed, so a misbaked build can never be treated as dev and allowed plain http.
  if (parsed === null) throw new Error('the app was built without a variant');
  const variant: Variant = parsed;
  // Fail closed on a misbaked release build: only dev may talk plain http (T-910 review), and the
  // e2e variant only to the host machine (T-908).
  if (variant !== 'dev')
    for (const [what, origin] of [
      ['API', apiOrigin],
      ['web', webOrigin],
    ] as const) {
      if (variant === 'e2e') {
        if (!isE2eOrigin(origin))
          throw new Error(`the e2e build has a ${what} origin that is not on the host machine`);
      } else if (!origin.startsWith('https://'))
        throw new Error(`the ${variant} build has a ${what} origin that is not https`);
    }
  const host = extra?.['exportsDownloadHost'];
  return {
    variant,
    apiOrigin,
    webOrigin,
    ...(typeof host === 'string' && host !== '' ? { exportsDownloadHost: host } : {}),
  };
}

/**
 * Whether an export download link may be fetched (T-932, ASVS V3.7.2), by web's rule: a pinned
 * host when the build has one; the `*.s3*.amazonaws.com` pattern only in dev and e2e; otherwise
 * every link is refused, so a staging or prod build without a pinned host never downloads.
 */
export function exportDownloadAllowed(raw: string, cfg: RuntimeConfig): boolean {
  if (cfg.exportsDownloadHost !== undefined)
    return isExportDownloadUrl(raw, cfg.exportsDownloadHost);
  if (cfg.variant === 'dev' || cfg.variant === 'e2e') return isExportDownloadUrl(raw);
  return false;
}

/**
 * The store page the update screen links to (T-914), baked by the release build as `extra.storeUrl`.
 * Only an https URL counts; anything else is null and the screen shows its words alone.
 */
export function readStoreUrl(extra: Record<string, unknown> | undefined): string | null {
  const raw = extra?.['storeUrl'];
  if (typeof raw !== 'string') return null;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && u.username === '' && u.password === '' ? u.href : null;
  } catch {
    return null;
  }
}

let cached: RuntimeConfig | undefined;

export function runtimeConfig(): RuntimeConfig {
  cached ??= readRuntimeConfig(Constants.expoConfig?.extra);
  return cached;
}
