/**
 * Page, Section, Stack, Cluster, Grid and PageHeader (T-907 section 2). `Page` is a scroll view inside
 * the safe area; `Grid` is one column below 600 pt wide and wraps to the width above it.
 */
import type { ReactNode } from 'react';
import {
  RefreshControl,
  ScrollView,
  View,
  useWindowDimensions,
  type ViewProps,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { IconButton } from './button';
import { ChevronLeftIcon } from './icons';
import { Text } from './text';
import { useTheme } from './theme';
import { space } from './tokens.gen';

export function Page({
  children,
  onRefresh,
  refreshing = false,
}: {
  children: ReactNode;
  /** Pull to refresh: set it and the page shows the system refresh control. */
  onRefresh?: () => void;
  refreshing?: boolean;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <ScrollView
      refreshControl={
        onRefresh === undefined ? undefined : (
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} />
        )
      }
      style={{ flex: 1, backgroundColor: theme.colors.bg }}
      contentContainerStyle={{
        padding: space.space3,
        paddingTop: space.space3 + insets.top,
        paddingBottom: space.space3 + insets.bottom,
        gap: space.space4,
      }}
    >
      {children}
    </ScrollView>
  );
}

const GAP = { '2': space.space2, '3': space.space3, '4': space.space4 } as const;

export function Stack({
  gap = '3',
  style,
  ...rest
}: ViewProps & { readonly gap?: keyof typeof GAP }) {
  return <View style={[{ gap: GAP[gap] }, style]} {...rest} />;
}

export function Cluster({ style, ...rest }: ViewProps) {
  return (
    <View
      style={[
        { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.space2 },
        style,
      ]}
      {...rest}
    />
  );
}

export const GRID_BREAKPOINT = 600;

/** Columns that fit `min` wide cells: one below 600 pt, so a phone shows a single column. */
export function gridColumns(width: number, min: number, gap: number = space.space3): number {
  if (width < GRID_BREAKPOINT) return 1;
  return Math.max(1, Math.floor((width + gap) / (min + gap)));
}

export function Grid({
  min = 192,
  children,
  style,
  ...rest
}: ViewProps & { readonly min?: 192 | 256 | 320; readonly children: ReactNode }) {
  const { width } = useWindowDimensions();
  const columns = gridColumns(width, min);
  const items = Array.isArray(children) ? (children as ReactNode[]) : [children];
  return (
    <View style={[{ gap: space.space3 }, style]} {...rest}>
      {Array.from({ length: Math.ceil(items.length / columns) }, (_, row) => (
        <View key={row} style={{ flexDirection: 'row', gap: space.space3 }}>
          {items.slice(row * columns, (row + 1) * columns).map((cell, i) => (
            <View key={i} style={{ flex: 1 }}>
              {cell}
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

/** The screen title, with an optional description, actions and a back control. */
export function PageHeader({
  title,
  description,
  actions,
  onBack,
  backLabel = 'Back',
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
  onBack?: () => void;
  backLabel?: string;
}) {
  return (
    <Stack gap="2">
      {onBack === undefined ? null : (
        <IconButton label={backLabel} icon={<ChevronLeftIcon />} onPress={onBack} />
      )}
      <Text variant="title" bold accessibilityRole="header">
        {title}
      </Text>
      {description === undefined ? null : <Text color="textMuted">{description}</Text>}
      {actions === undefined ? null : <Cluster>{actions}</Cluster>}
    </Stack>
  );
}

export function Section({
  title,
  description,
  actions,
  children,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Stack>
      <Stack gap="2">
        <Text variant="lg" bold accessibilityRole="header">
          {title}
        </Text>
        {description === undefined ? null : <Text color="textMuted">{description}</Text>}
        {actions === undefined ? null : <Cluster>{actions}</Cluster>}
      </Stack>
      {children}
    </Stack>
  );
}
