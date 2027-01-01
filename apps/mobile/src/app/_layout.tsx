import { useEffect, useMemo } from 'react';
import { Linking } from 'react-native';
import { getRandomBytes } from 'expo-crypto';
import { Stack, usePathname, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import Constants from 'expo-constants';
import { installE2eIfBuilt } from '../config/e2e-hook';
import { readStoreUrl } from '../config/runtime';
import { useUpdateRequired } from '../data/update-required';
import { apnsEnvFor } from '../notifications/apns-env';
import { expoPushPort } from '../notifications/expo-port';
import { PushRoot } from '../notifications/PushRoot';
import { PrivacyCover } from '../security/privacy-cover';
import { sweepPracticeRecordings } from '../security/recording';
import { AppData, useSignedIn } from '../shell/app-data';
import { appSource } from '../shell/app-source';
import { UpdateRequiredScreen } from '../shell/update-required-screen';
import { appTelemetry, globalErrorUtils, setCurrentScreen } from '../telemetry';

installE2eIfBuilt();
// Before any screen renders, so a crash on the first one is kept for the next launch (T-936 D5).
const errorUtils = globalErrorUtils();
if (errorUtils !== undefined) appTelemetry.installCrashes(errorUtils);
// A crash or a kill mid-recording leaves a file; none survives a launch (T-928 D6, I10).
sweepPracticeRecordings('launch');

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
function RootStack({ push }: { readonly push: boolean }) {
  const signedIn = useSignedIn();
  return (
    <>
      {push && signedIn ? <PushSession /> : null}
      <Stack screenOptions={{ headerShown: false }}>
        <Stack.Screen name="index" />
        <Stack.Protected guard={signedIn}>
          <Stack.Screen name="(tabs)" />
          <Stack.Screen name="applications/[applicationId]" />
          <Stack.Screen name="applications/[applicationId]/copy" />
          <Stack.Screen name="applications/[applicationId]/copy/[fieldId]" />
          <Stack.Screen name="interviews/[itemId]/prep" />
          <Stack.Screen name="interviews/practice/index" />
          <Stack.Screen name="interviews/practice/[sessionId]" />
          <Stack.Screen name="review/[applicationId]" />
        </Stack.Protected>
      </Stack>
    </>
  );
}

/** Push needs a real session: fake-API and no-session builds never touch the notification module. */
function PushSession() {
  const port = useMemo(() => expoPushPort(), []);
  // Sandbox for every build but prod: TestFlight and dev builds get sandbox tokens (T-934 D5).
  const apnsEnv = apnsEnvFor();
  return <PushRoot port={port} apnsEnv={apnsEnv} />;
}

/**
 * Once the server refuses this build (426), the update page replaces the whole app (T-914), push
 * registration included: nothing else runs until the person updates.
 */
function GatedStack({ push }: { readonly push: boolean }) {
  const updateRequired = useUpdateRequired();
  if (updateRequired)
    return (
      <UpdateRequiredScreen
        storeUrl={readStoreUrl(Constants.expoConfig?.extra)}
        openLink={openLink}
      />
    );
  return <RootStack push={push} />;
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
        <GatedStack push={source.kind === 'session'} />
      </AppData>
    </PrivacyCover>
  );
}
