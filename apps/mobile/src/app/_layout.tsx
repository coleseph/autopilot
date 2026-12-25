import { useEffect, useMemo } from 'react';
import { AppState, Linking } from 'react-native';
import { getRandomBytes } from 'expo-crypto';
import { Stack, usePathname, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { installE2eIfBuilt } from '../config/e2e-hook';
import { PrivacyCover } from '../security/privacy-cover';
import { AppData, useSignedIn } from '../shell/app-data';
import { appSource } from '../shell/app-source';
import {
  appTelemetry,
  globalErrorUtils,
  hermesInternal,
  setCurrentScreen,
  type SendingDeps,
} from '../telemetry';

installE2eIfBuilt();
// Before any screen renders, so a crash on the first one is kept for the next launch (T-936 D5).
const errorUtils = globalErrorUtils();
if (errorUtils !== undefined) appTelemetry.installCrashes(errorUtils);
// Release builds only: in development React Native's own tracker shows the warning (T-936 D3).
if (!__DEV__) appTelemetry.installRejections(hermesInternal());

/** When the health events go out (T-936 D6); the data layer adds the transport and the gate. */
const TELEMETRY: Omit<SendingDeps, 'transport' | 'canSend'> = {
  flush: (transport) => appTelemetry.flush(transport),
  every: (ms, fn) => {
    const id = setInterval(fn, ms);
    return () => {
      clearInterval(id);
    };
  },
  onBackground: (fn) => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background') fn();
    });
    return () => {
      sub.remove();
    };
  },
};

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

/**
 * Root layout (T-903): the stack under the app-switcher cover (T-911 R4) and the one data layer
 * (T-912 part 4). Health events are sent only while a session is signed in and unlocked: the data
 * layer starts `startSending` with the session's transport (T-936 D6).
 */
export default function RootLayout() {
  const source = useMemo(() => appSource(), []);
  const screen = usePathname();
  return (
    <PrivacyCover>
      <TelemetryTracker />
      <StatusBar style="auto" />
      <AppData
        source={source}
        screen={screen}
        openLink={openLink}
        randomBytes={getRandomBytes}
        telemetry={TELEMETRY}
      >
        <RootStack />
      </AppData>
    </PrivacyCover>
  );
}
