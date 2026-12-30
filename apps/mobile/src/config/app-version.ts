import { EXTENSION_VERSION_RE } from '@autopilot/contracts';

/**
 * This build's store version as the server's minimum-version gate reads it (T-914), or undefined.
 * A build with no usable version sends none, and never a made-up one: a guess such as `0.0.0` would
 * read as a very old build. The server refuses a call with no version once a minimum is set, which
 * is the right answer for a build that cannot say what it is (a dev build; stores refuse 0.0.x).
 */
export function readAppVersion(version: unknown): string | undefined {
  return typeof version === 'string' && EXTENSION_VERSION_RE.test(version) ? version : undefined;
}
