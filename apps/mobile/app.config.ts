import type { ExpoConfig } from 'expo/config';
import { resolveVariant, returnLinkClaims } from './src/config/variants.ts';

/**
 * Expo config for the three build variants (T-903). The API and web origins are baked into `extra` at build
 * time; the app reads it from there and nowhere else (src/config/runtime.ts).
 */
const v = resolveVariant(process.env);
// Inlined into the bundle by Metro (T-908): only an e2e build contains the e2e-only modules.
process.env.EXPO_PUBLIC_APP_VARIANT ??= v.variant;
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
    intentFilters: claims.intentFilters.map((f) => ({
      ...f,
      data: [...f.data],
      category: [...f.category],
    })),
  },
  plugins: ['expo-router'],
  experiments: { typedRoutes: true },
  extra: { variant: v.variant, apiOrigin: v.apiOrigin, webOrigin: v.webOrigin },
};

export default config;
