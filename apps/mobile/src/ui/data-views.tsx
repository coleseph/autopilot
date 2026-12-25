/**
 * StatTile, StatGroup, the skeleton set and LoadingRegion (T-907 section 2). A tile is read as one
 * element ("Applications sent, 12"); a group wraps to two columns and to one at 200% text.
 */
import { Children, type ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import { useFontScale } from './accessibility';
import { Skeleton } from './states';
import { Badge } from './surfaces';
import { Card } from './surfaces';
import { Text } from './text';
import { space } from './tokens.gen';

export function StatTile({
  label,
  value,
  delta,
  onPress,
}: {
  readonly label: string;
  readonly value: string;
  readonly delta?: {
    readonly text: string;
    readonly tone?: 'neutral' | 'success' | 'warning' | 'danger';
  };
  readonly onPress?: () => void;
}) {
  const body = (
    <Card>
      <Text variant="sm" color="textMuted">
        {label}
      </Text>
      <Text variant="display" bold>
        {value}
      </Text>
      {delta === undefined ? null : <Badge tone={delta.tone ?? 'neutral'}>{delta.text}</Badge>}
    </Card>
  );
  const name = [label, value, delta?.text].filter(Boolean).join(', ');
  return onPress === undefined ? (
    <View accessible accessibilityLabel={name} accessibilityRole="summary">
      {body}
    </View>
  ) : (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={name}
      accessibilityState={{}}
      onPress={onPress}
    >
      {body}
    </Pressable>
  );
}

export function StatGroup({ children }: { readonly children: ReactNode }) {
  const scale = useFontScale();
  const columns = scale >= 2 ? 1 : 2;
  const items = Children.toArray(children);
  return (
    <View style={{ gap: space.space3 }}>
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

export function SkeletonText({ lines = 3 }: { readonly lines?: number }) {
  return (
    <View style={{ gap: space.space2 }}>
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} shape="line" width={i === lines - 1 ? '60%' : '100%'} />
      ))}
    </View>
  );
}

export function SkeletonCard() {
  return (
    <Card>
      <SkeletonText lines={3} />
    </Card>
  );
}

/** Skeleton cards, matching the card list that replaces a table on a phone. */
export function SkeletonTable({ rows = 4 }: { readonly rows?: number; readonly columns?: number }) {
  return (
    <View style={{ gap: space.space2 }}>
      {Array.from({ length: rows }, (_, i) => (
        <SkeletonCard key={i} />
      ))}
    </View>
  );
}

export function SkeletonBoard({ columns = 4 }: { readonly columns?: number }) {
  return (
    <View style={{ gap: space.space2 }}>
      <Skeleton shape="line" size="lg" />
      {Array.from({ length: Math.min(columns, 3) }, (_, i) => (
        <SkeletonCard key={i} />
      ))}
    </View>
  );
}

/** Wraps content that is loading: busy to screen readers, announced once. */
export function LoadingRegion({
  label,
  busy = true,
  children,
}: {
  readonly label: string;
  readonly busy?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <View accessibilityLabel={label} accessibilityState={{ busy }} accessibilityLiveRegion="polite">
      {children}
    </View>
  );
}
