import type { ExpoConfig } from 'expo/config';
import { buildIdFromEnv, releaseFromEnv } from './src/config/release.ts';
import { appLinkFilters } from './src/config/app-links.ts';
import { resolveVariant, returnLinkClaims } from './src/config/variants.ts';

/**
 * Expo config for the three build variants (T-903). The API and web origins are baked into `extra` at build
 * time; the app reads it from there and nowhere else (src/config/runtime.ts).
 */
const v = resolveVariant(process.env);
// Inlined into the bundle by Metro (T-908): only an e2e build contains the e2e-only modules.
process.env.EXPO_PUBLIC_APP_VARIANT ??= v.variant;
const IOS_DEPLOYMENT_TARGET = '17.4';
/** Android 10. */
const ANDROID_MIN_SDK = 29;
// The sign-in return link `${webOrigin}/m/callback`, claimed for this variant only (T-910).
const claims = returnLinkClaims(v.webOrigin);
// The one host an export download may come from (T-932); staging and prod refuse every link
// without it (src/config/runtime.ts exportDownloadAllowed).
const exportsHost: unknown = process.env['EXPORTS_DOWNLOAD_HOST'];
// Version and build number come from the release tag (T-939 D3); a dev build has none.
const release = releaseFromEnv(v.variant, process.env);

const config: ExpoConfig = {
  name: v.name,
  slug: 'autopilot',
  version: release.version,
  orientation: 'portrait',
  scheme: v.scheme,
  userInterfaceStyle: 'automatic',
  // No over-the-air JavaScript updates at launch (MD-07): the updates module is not configured.
  ios: {
    bundleIdentifier: v.appId,
    supportsTablet: false,
    associatedDomains: [...claims.associatedDomains],
    buildNumber: String(release.buildNumber),
    // Oldest supported iOS is 17.4 (MD-05, T-911 R9).
    deploymentTarget: IOS_DEPLOYMENT_TARGET,
  },
  android: {
    package: v.appId,
    versionCode: release.buildNumber,
    // No backup or device transfer of app data (T-911 R8); the plugin below also fixes it.
    allowBackup: false,
    intentFilters: [...claims.intentFilters, ...appLinkFilters(v.webOrigin, v.variant)].map(
      (f) => ({
        ...f,
        data: [...f.data],
        category: [...f.category],
      }),
    ),
  },
  plugins: [
    'expo-router',
    // Android 10 is the oldest supported version, and no plain-http traffic (MD-05, T-911 R9).
    [
      'expo-build-properties',
      {
        android: { minSdkVersion: ANDROID_MIN_SDK, usesCleartextTraffic: false },
      },
    ],
    // T-911 R8 and R9: backup off, cleartext off, ATS at its defaults; only dev and e2e
    // may reach loopback over http (T-908), and this is the one network security config writer.
    ['./plugins/with-device-privacy/index.ts', { variant: v.variant }],
    // T-935: the push entitlement (APNs environment follows the variant) and the Android channel set up.
    ['expo-notifications', { mode: v.variant === 'prod' ? 'production' : 'development' }],
    // T-928 D3 to D5, section 3: the microphone is asked for in context, only to answer a practice
    // question out loud. No background recording, and RECORD_AUDIO is the only audio permission.
    [
      'expo-audio',
      {
        microphonePermission:
          'Autopilot uses the microphone only when you choose to answer a practice interview question out loud. The recording is sent for transcription and deleted within 24 hours.',
        enableBackgroundRecording: false,
      },
    ],
  ],
  experiments: { typedRoutes: true },
  // The commit the build came from (T-936): crash reports name it so they can be symbolicated.
  extra: {
    variant: v.variant,
    apiOrigin: v.apiOrigin,
    webOrigin: v.webOrigin,
    buildId: buildIdFromEnv(process.env),
    ...(typeof exportsHost === 'string' && exportsHost !== ''
      ? { exportsDownloadHost: exportsHost }
      : {}),
  },
};

export default config;
