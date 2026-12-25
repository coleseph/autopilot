/**
 * The theme (T-907 D4). It follows the system unless the user chose Light or Dark. Where that choice
 * is stored is T-911's secure-store wrapper (a second listed non-secret key next to the app-lock
 * flag); until it lands the provider takes the preference as a prop and defaults to the system.
 */
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useColorScheme } from 'react-native';
import { colors, shadows, type ThemeName } from './tokens.gen';

export type ThemePreference = 'system' | 'light' | 'dark';

export interface Theme {
  readonly name: ThemeName;
  readonly colors: (typeof colors)[ThemeName];
  readonly shadows: (typeof shadows)[ThemeName];
}

const PreferenceContext = createContext<ThemePreference>('system');

export function ThemeProvider({
  preference,
  children,
}: {
  readonly preference: ThemePreference;
  readonly children: ReactNode;
}) {
  return <PreferenceContext.Provider value={preference}>{children}</PreferenceContext.Provider>;
}

/** The colour theme in force: the user's choice, else the system's, else light. */
export function resolveTheme(
  preference: ThemePreference,
  system: string | null | undefined,
): ThemeName {
  if (preference === 'light' || preference === 'dark') return preference;
  return system === 'dark' ? 'dark' : 'light';
}

export function useTheme(): Theme {
  const preference = useContext(PreferenceContext);
  const system = useColorScheme();
  const name = resolveTheme(preference, system);
  return useMemo(() => ({ name, colors: colors[name], shadows: shadows[name] }), [name]);
}
