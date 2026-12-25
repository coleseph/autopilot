import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { installE2eIfBuilt } from '../config/e2e-hook';
import { PrivacyCover } from '../security/privacy-cover';

installE2eIfBuilt();

/**
 * Root layout (T-903): a plain stack, under the app-switcher cover (T-911 R4). Navigation,
 * session and screens arrive in T-907 onward.
 */
export default function RootLayout() {
  return (
    <PrivacyCover>
      <StatusBar style="auto" />
      <Stack screenOptions={{ headerShown: false }} />
    </PrivacyCover>
  );
}
