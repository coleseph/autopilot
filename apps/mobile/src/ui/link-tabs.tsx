/**
 * LinkTabs as a segmented control (T-907 D12): our own, with the counts. It reports the chosen tab;
 * the screen switches route with `router.replace`, so back does not step through every tab.
 */
import { Pressable, View } from 'react-native';
import { minTarget } from './accessibility';
import { haptic } from './haptics';
import { Text } from './text';
import { useTheme } from './theme';
import { radius, space } from './tokens.gen';

export interface LinkTab {
  readonly id: string;
  readonly label: string;
  readonly count?: number;
}

export function LinkTabs({
  label,
  tabs,
  value,
  onSelect,
}: {
  readonly label: string;
  readonly tabs: readonly LinkTab[];
  readonly value: string;
  readonly onSelect: (id: string) => void;
}) {
  const theme = useTheme();
  return (
    <View
      accessibilityRole="tablist"
      accessibilityLabel={label}
      style={{
        flexDirection: 'row',
        backgroundColor: theme.colors.sunken,
        borderRadius: radius.radius,
        padding: 2,
      }}
    >
      {tabs.map((t) => {
        const selected = t.id === value;
        const name = t.count === undefined ? t.label : `${t.label}, ${String(t.count)}`;
        return (
          <Pressable
            key={t.id}
            accessibilityRole="tab"
            accessibilityLabel={name}
            accessibilityState={{ selected }}
            onPress={() => {
              if (!selected) void haptic('selection');
              onSelect(t.id);
            }}
            style={{
              flex: 1,
              minHeight: minTarget(),
              paddingHorizontal: space.space2,
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: radius.radius - 2,
              backgroundColor: selected ? theme.colors.raised : 'transparent',
            }}
          >
            <Text dense bold={selected} color={selected ? 'text' : 'textMuted'} numberOfLines={2}>
              {name}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** The same control under its native name. */
export const SegmentedControl = LinkTabs;
