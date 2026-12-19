/**
 * Hard ceilings and defaults for profiles (docs/design/T-202.md section 5).
 * Plan entitlements (T-508) may only lower these. Ceilings are per user, summed across profiles.
 */
export const LIMITS_VERSION = 1;

export const HARD_DAILY_CEILING = 25;
export const HARD_WEEKLY_CEILING = 100;
export const PROFILE_DAILY_CAP_MAX = 25;
export const PROFILE_WEEKLY_CAP_MAX = 100;
export const FIT_THRESHOLD_FLOOR = 50;
export const FIT_THRESHOLD_MAX = 100;
export const MAX_ACTIVE_PROFILES = 10;
export const MAX_TITLES_PER_PROFILE = 10;
export const COMPANY_COOLDOWN_DAYS = 7;

/** System defaults when neither the profile nor the user sets a value (doc 07). Auto is never a default. */
export const SYSTEM_DEFAULTS = {
  autonomy: 'one_tap',
  dailyCap: 10,
  weeklyCap: 50,
  fitThreshold: 70,
} as const;

export interface Limits {
  hardDaily: number;
  hardWeekly: number;
}

export const DEFAULT_LIMITS: Limits = {
  hardDaily: HARD_DAILY_CEILING,
  hardWeekly: HARD_WEEKLY_CEILING,
};

export interface UsageWindow {
  day: number;
  week: number;
}

export interface Allowance {
  day: number;
  week: number;
}

/**
 * Remaining applications a profile may submit now: min(profile remaining, user remaining).
 * `userUsage` is counted from the user's applications, never from profile rows, so adding or
 * duplicating profiles cannot raise the total (S1, AB-01). Plan limits may only lower the ceilings.
 */
export function capAllowance(
  profileCaps: { dailyCap: number; weeklyCap: number },
  profileUsage: UsageWindow,
  userUsage: UsageWindow,
  limits: Limits = DEFAULT_LIMITS,
): Allowance {
  const hardDaily = Math.min(limits.hardDaily, HARD_DAILY_CEILING);
  const hardWeekly = Math.min(limits.hardWeekly, HARD_WEEKLY_CEILING);
  const clamp = (n: number) => Math.max(0, n);
  return {
    day: clamp(
      Math.min(
        profileCaps.dailyCap - profileUsage.day,
        hardDaily - userUsage.day,
        // a profile can never exceed the user's whole-day budget on its own
        PROFILE_DAILY_CAP_MAX - profileUsage.day,
      ),
    ),
    week: clamp(
      Math.min(
        profileCaps.weeklyCap - profileUsage.week,
        hardWeekly - userUsage.week,
        PROFILE_WEEKLY_CAP_MAX - profileUsage.week,
      ),
    ),
  };
}
