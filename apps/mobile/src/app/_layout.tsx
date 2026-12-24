import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';

/** Root layout (T-903): a plain stack. Navigation, session and screens arrive in T-907 onward. */
export default function RootLayout() {
  return (
    <>
      <StatusBar style="auto" />
      <Stack screenOptions={{ headerShown: false }} />
    </>
  );
}
