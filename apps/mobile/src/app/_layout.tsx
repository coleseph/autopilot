import { useEffect, useMemo } from 'react';
import { Linking } from 'react-native';
import { getRandomBytes } from 'expo-crypto';
import { Stack, usePathname, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import Constants from 'expo-constants';
import { installE2eIfBuilt } from '../config/e2e-hook';
import { readStoreUrl } from '../config/runtime';
import { useUpdateRequired } from '../data/update-required';
import { PrivacyCover } from '../security/privacy-cover';
import { AppData, useSignedIn } from '../shell/app-data';
import { appSource } from '../shell/app-source';
import { UpdateRequiredScreen } from '../shell/update-required-screen';
import { appTelemetry, globalErrorUtils, setCurrentScreen } from '../telemetry';

installE2eIfBuilt();
// Before any screen renders, so a crash on the first one is kept for the next launch (T-936 D5).
const errorUtils = globalErrorUtils();
if (errorUtils !== undefined) appTelemetry.installCrashes(errorUtils);

/** Tells the crash handler which screen is showing, and marks the first render (app.start). */
function TelemetryTracker() {
  const segments = useSegments();
  useEffect(() => {
    setCurrentScreen(segments);
  }, [segments]);
  useEffect(() => {
    appTelemetry.started();
  }, []);
  return null;
}

const openLink = (url: string): void => {
  void Linking.openURL(url);
};

/**
 * Only the sign-in gate at `/` shows until a session is signed in. Every other route is a guarded
 * screen of this stack, so a deep link to one while signed out lands on the gate (T-912 part 4).
 */
function RootStack() {
  const signedIn = useSignedIn();
  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Screen name="index" />
      <Stack.Protected guard={signedIn}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="applications/[applicationId]" />
        <Stack.Screen name="interviews/[itemId]/prep" />
      </Stack.Protected>
    </Stack>
  );
}

/** Once the server refuses this build (426), the update page replaces the whole app (T-914). */
function GatedStack() {
  const updateRequired = useUpdateRequired();
  if (updateRequired)
    return (
      <UpdateRequiredScreen
        storeUrl={readStoreUrl(Constants.expoConfig?.extra)}
        openLink={openLink}
      />
    );
  return <RootStack />;
}

/**
 * Root layout (T-903): the stack under the app-switcher cover (T-911 R4) and the one data layer
 * (T-912 part 4). Events are sent once a session exists: the session mount calls
 * `appTelemetry.flush(transport)` every FLUSH_EVERY_MS and on background (T-936).
 */
export default function RootLayout() {
  const source = useMemo(() => appSource(), []);
  const screen = usePathname();
  return (
    <PrivacyCover>
      <TelemetryTracker />
      <StatusBar style="auto" />
      <AppData source={source} screen={screen} openLink={openLink} randomBytes={getRandomBytes}>
        <GatedStack />
      </AppData>
    </PrivacyCover>
  );
}
