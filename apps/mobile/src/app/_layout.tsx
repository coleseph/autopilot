import { useEffect } from 'react';
import { Stack, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { installE2eIfBuilt } from '../config/e2e-hook';
import { PrivacyCover } from '../security/privacy-cover';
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

/**
 * Root layout (T-903): a plain stack, under the app-switcher cover (T-911 R4). Navigation,
 * session and screens arrive in T-907 onward. Events are sent once a session exists: the session
 * mount calls `appTelemetry.flush(transport)` every FLUSH_EVERY_MS and on background (T-936).
 */
export default function RootLayout() {
  return (
    <PrivacyCover>
      <TelemetryTracker />
      <StatusBar style="auto" />
      <Stack screenOptions={{ headerShown: false }} />
    </PrivacyCover>
  );
}
