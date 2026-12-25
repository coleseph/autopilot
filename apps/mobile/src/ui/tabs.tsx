/** In-screen tabs (T-907 section 2): a tab list with one selected tab, and the selected panel below. */
import type { ReactNode } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { minTarget } from './accessibility';
import { haptic } from './haptics';
import { Text } from './text';
import { useTheme } from './theme';
import { space } from './tokens.gen';

export interface TabItem {
  readonly id: string;
  readonly label: string;
  readonly count?: number;
}

export function Tabs({
  label,
  tabs,
  value,
  onChange,
  children,
}: {
  readonly label: string;
  readonly tabs: readonly TabItem[];
  readonly value: string;
  readonly onChange: (id: string) => void;
  readonly children?: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View style={{ gap: space.space3 }}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        accessibilityRole="tablist"
        accessibilityLabel={label}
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
                onChange(t.id);
              }}
              style={{
                minHeight: minTarget(),
                paddingHorizontal: space.space3,
                justifyContent: 'center',
                borderBottomWidth: 3,
                borderBottomColor: selected ? theme.colors.primary : 'transparent',
              }}
            >
              <Text bold={selected} dense color={selected ? 'primary' : 'textMuted'}>
                {name}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
      {children}
    </View>
  );
}
