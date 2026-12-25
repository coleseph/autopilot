import type { ExpoConfig } from 'expo/config';
import { resolveVariant, returnLinkClaims } from './src/config/variants.ts';

/**
 * Expo config for the three build variants (T-903). The API and web origins are baked into `extra` at build
 * time; the app reads it from there and nowhere else (src/config/runtime.ts).
 */
const v = resolveVariant(process.env);
// The sign-in return link `${webOrigin}/m/callback`, claimed for this variant only (T-910).
const claims = returnLinkClaims(v.webOrigin);

const config: ExpoConfig = {
  name: v.name,
  slug: 'autopilot',
  version: '0.0.1',
  orientation: 'portrait',
  scheme: v.scheme,
  userInterfaceStyle: 'automatic',
  // No over-the-air JavaScript updates at launch (MD-07): the updates module is not configured.
  ios: {
    bundleIdentifier: v.appId,
    supportsTablet: false,
    associatedDomains: [...claims.associatedDomains],
    // Oldest supported iOS is 17.4 (MD-05); applied by expo-build-properties in T-939.
  },
  android: {
    package: v.appId,
    // No backup or device transfer of app data (T-911 R8); the plugin below also fixes it.
    allowBackup: false,
    intentFilters: claims.intentFilters.map((f) => ({
      ...f,
      data: [...f.data],
      category: [...f.category],
    })),
  },
  // T-911 R8 and R9: backup off, cleartext off, ATS at its defaults (dev may reach loopback).
  plugins: ['expo-router', ['./plugins/with-device-privacy/index.ts', { variant: v.variant }]],
  experiments: { typedRoutes: true },
  extra: { variant: v.variant, apiOrigin: v.apiOrigin, webOrigin: v.webOrigin },
};

export default config;
