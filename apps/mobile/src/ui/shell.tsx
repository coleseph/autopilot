/**
 * The shell (T-907 section 2): web's side navigation becomes a tab bar with the top destinations and a
 * "More" list for the rest. T-912 fixes the destination list; this supplies the look and the list.
 */
import type { ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import { minTarget } from './accessibility';
import { ChevronDownIcon } from './icons';
import { Text } from './text';
import type { Theme } from './theme';
import { useTheme } from './theme';
import { space } from './tokens.gen';

/** Options for expo-router's `<Tabs screenOptions>`: the bar in the theme's colours, at least 49 tall. */
export function tabBarScreenOptions(theme: Theme) {
  return {
    headerShown: false,
    tabBarActiveTintColor: theme.colors.primary,
    tabBarInactiveTintColor: theme.colors.textMuted,
    tabBarStyle: { backgroundColor: theme.colors.raised, borderTopColor: theme.colors.border },
    tabBarLabelStyle: { fontSize: 12 },
  } as const;
}

export function useTabBarOptions() {
  return tabBarScreenOptions(useTheme());
}

export interface MoreItem {
  readonly id: string;
  readonly label: string;
  readonly onPress: () => void;
}

/** The "More" screen: the secondary destinations as a list, instead of a drawer behind a button. */
export function MoreList({
  items,
  footer,
}: {
  readonly items: readonly MoreItem[];
  readonly footer?: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View style={{ gap: space.space1 }}>
      {items.map((i) => (
        <Pressable
          key={i.id}
          accessibilityRole="button"
          accessibilityLabel={i.label}
          accessibilityState={{}}
          onPress={i.onPress}
          style={{
            minHeight: minTarget(),
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            borderBottomWidth: 1,
            borderBottomColor: theme.colors.border,
          }}
        >
          <Text>{i.label}</Text>
          <View style={{ transform: [{ rotate: '-90deg' }] }}>
            <ChevronDownIcon color="textMuted" />
          </View>
        </Pressable>
      ))}
      {footer}
    </View>
  );
}
