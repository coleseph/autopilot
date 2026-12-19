/**
 * Minimum extension version (T-510 CO-8). The extension sends its manifest version on every API
 * call; the API refuses an extension request below `EXTENSION_MIN_VERSION` with 403 and the issue
 * code `upgrade_required`, so an old or compromised build can be cut off without unpublishing.
 */
export const EXTENSION_VERSION_HEADER = 'x-autopilot-extension-version';

/** Chrome manifest versions: one to four dot-separated integers, each 0..65535, no leading zeros. */
export const EXTENSION_VERSION_PATTERN = /^(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){0,3}$/;

export function parseExtensionVersion(v: string): number[] | null {
  if (!EXTENSION_VERSION_PATTERN.test(v)) return null;
  const parts = v.split('.').map(Number);
  if (parts.some((p) => p > 65535)) return null;
  while (parts.length < 4) parts.push(0);
  return parts;
}

/** True when `version` is a valid version at or above `min`. Anything unparsable is below. */
export function extensionVersionAtLeast(version: string | undefined, min: string): boolean {
  const m = parseExtensionVersion(min);
  if (m === null) throw new Error('invalid minimum extension version');
  const v = version === undefined ? null : parseExtensionVersion(version);
  if (v === null) return false;
  for (let i = 0; i < 4; i++) {
    const a = v[i] ?? 0;
    const b = m[i] ?? 0;
    if (a !== b) return a > b;
  }
  return true;
}

export const UPGRADE_REQUIRED = 'upgrade_required';
