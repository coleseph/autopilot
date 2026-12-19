import { SYSTEM_DEFAULTS } from './limits.js';

export type Autonomy = 'manual' | 'one_tap' | 'auto';

export interface ProfileSettings {
  autonomy: Autonomy | null;
  dailyCap: number | null;
  weeklyCap: number | null;
  fitThreshold: number | null;
}

export interface UserSettingsDefaults {
  defaultAutonomy: Autonomy | null;
}

export interface EffectiveSettings {
  autonomy: Autonomy;
  dailyCap: number;
  weeklyCap: number;
  fitThreshold: number;
}

export type SettingKey = keyof ProfileSettings;

/** profile value, then user default, then system default. `auto` is never a system default (ADR-0003). */
export function resolveSetting<K extends SettingKey>(
  profile: ProfileSettings,
  user: UserSettingsDefaults,
  key: K,
): EffectiveSettings[K] {
  const own = profile[key];
  if (own !== null) return own as EffectiveSettings[K];
  if (key === 'autonomy' && user.defaultAutonomy)
    return user.defaultAutonomy as EffectiveSettings[K];
  return SYSTEM_DEFAULTS[key];
}

export function resolveAllSettings(
  profile: ProfileSettings,
  user: UserSettingsDefaults,
): EffectiveSettings {
  return {
    autonomy: resolveSetting(profile, user, 'autonomy'),
    dailyCap: resolveSetting(profile, user, 'dailyCap'),
    weeklyCap: resolveSetting(profile, user, 'weeklyCap'),
    fitThreshold: resolveSetting(profile, user, 'fitThreshold'),
  };
}
