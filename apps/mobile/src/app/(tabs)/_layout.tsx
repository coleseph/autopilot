import { Tabs } from 'expo-router';
import { MOBILE_TAB_SLUGS, NAV_SECTIONS } from '@autopilot/app-client/nav';
import { useTheme } from '../../ui';

/**
 * The tab bar (T-912 D1, D2): the four tab sections from the shared list, then More. Each tab is
 * its own route folder, so the section items never share a file.
 */
export default function TabsLayout() {
  const { colors } = useTheme();
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.textMuted,
        tabBarStyle: { backgroundColor: colors.bg, borderTopColor: colors.border },
      }}
    >
      {MOBILE_TAB_SLUGS.map((slug) => (
        <Tabs.Screen
          key={slug}
          name={`${slug}/index`}
          options={{ title: NAV_SECTIONS.find((s) => s.slug === slug)?.label ?? slug }}
        />
      ))}
      <Tabs.Screen name="more" options={{ title: 'More' }} />
    </Tabs>
  );
}
