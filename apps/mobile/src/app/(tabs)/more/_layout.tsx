import { Stack } from 'expo-router';
import { useTheme } from '../../../ui';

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
