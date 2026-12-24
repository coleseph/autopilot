import {
  EXTENSION_REFRESH_ABSOLUTE_S,
  EXTENSION_REFRESH_IDLE_S,
  MOBILE_REFRESH_ABSOLUTE_S,
  MOBILE_REFRESH_IDLE_S,
} from '@autopilot/contracts';

export const REFRESH_IDLE_MS = EXTENSION_REFRESH_IDLE_S * 1000;
export const REFRESH_ABSOLUTE_MS = EXTENSION_REFRESH_ABSOLUTE_S * 1000;

/** Refresh lifetimes per audience (T-901 T2: the phone keeps 30 days idle, 180 days absolute). */
export const REFRESH_LIMITS_MS = {
  extension: { idleMs: REFRESH_IDLE_MS, absoluteMs: REFRESH_ABSOLUTE_MS },
  mobile: { idleMs: MOBILE_REFRESH_IDLE_S * 1000, absoluteMs: MOBILE_REFRESH_ABSOLUTE_S * 1000 },
} as const;

/**
 * T-910 section 5.3: a phone whose refresh response was lost may present its used token again,
 * with a fresh device proof, for this long after first use, and this many times per family.
 */
export const MOBILE_LATE_RETRY = { windowMs: 24 * 60 * 60 * 1000, maxPerWindow: 3 } as const;
