import { Stack } from 'expo-router';
import { useTheme } from '../../../ui';

/** A deep link into a section opens with the More list beneath it, so back goes to the list. */
export const unstable_settings = { anchor: 'index' };

/** More is a stack, so a section opened from the list goes back to the list (T-912 D12). */
export default function MoreLayout() {
  const { colors } = useTheme();
  return (
    <Stack
      screenOptions={{
        headerStyle: { backgroundColor: colors.bg },
        headerTintColor: colors.text,
      }}
    >
      <Stack.Screen name="index" options={{ title: 'More', headerShown: false }} />
    </Stack>
  );
}
