import { runtimeConfig } from '../config/runtime';

/**
 * The APNs environment sent with an iOS token (T-934 D5): production only for a prod build.
 * Anything else, including a build whose config cannot be read, is sandbox, which the server
 * refuses in prod, so a wrong guess can never deliver to the wrong place.
 */
export function apnsEnvFor(
  read: () => { readonly variant: string } = runtimeConfig,
): 'sandbox' | 'production' {
  try {
    return read().variant === 'prod' ? 'production' : 'sandbox';
  } catch {
    return 'sandbox';
  }
}
