/**
 * Loading, empty and error states and the skeleton block (T-907 section 2). A skeleton is decorative
 * and hidden from screen readers; the state that holds it announces itself once.
 */
import { useEffect, useRef, type ReactNode } from 'react';
import { Animated, View, type ViewProps } from 'react-native';
import { useReducedMotion } from './accessibility';
import { Button } from './button';
import { Text } from './text';
import { useTheme } from './theme';
import { radius, space } from './tokens.gen';

type SkeletonShape = 'line' | 'block' | 'circle';
type SkeletonSize = 'sm' | 'md' | 'lg';

const HEIGHT: Record<SkeletonShape, Record<SkeletonSize, number>> = {
  line: { sm: 10, md: 14, lg: 18 },
  block: { sm: 40, md: 80, lg: 120 },
  circle: { sm: 24, md: 40, lg: 64 },
};

/** Placeholder block while content loads. It shimmers unless the system asks for less motion (D8). */
export function Skeleton({
  shape = 'block',
  size = 'md',
  width,
}: {
  shape?: SkeletonShape;
  size?: SkeletonSize;
  width?: number | `${number}%`;
}) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const pulse = useRef(new Animated.Value(0.6)).current;
  useEffect(() => {
    if (reduced) {
      pulse.setValue(0.8);
      return undefined;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 700, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0.6, duration: 700, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => {
      loop.stop();
    };
  }, [reduced, pulse]);
  const h = HEIGHT[shape][size];
  return (
    <Animated.View
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={{
        opacity: pulse,
        height: h,
        width: shape === 'circle' ? h : (width ?? '100%'),
        borderRadius: shape === 'circle' ? radius.radiusPill : radius.radius,
        backgroundColor: theme.colors.sunken,
      }}
    />
  );
}

const stateBox = { gap: space.space2, padding: space.space3 } as const;

/** Three skeleton rows with one polite announcement, so a screen reader hears "Loading" once. */
export function LoadingState({ label = 'Loading' }: { label?: string }) {
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityState={{ busy: true }}
      accessibilityLiveRegion="polite"
      style={stateBox}
    >
      <Skeleton />
      <Skeleton />
      <Skeleton />
    </View>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <View style={stateBox}>
      <Text variant="lg" bold accessibilityRole="header">
        {title}
      </Text>
      <Text color="textMuted">{description}</Text>
      {action}
    </View>
  );
}

/** Error text is plain language and never carries the underlying exception message. */
export function ErrorState({
  title = 'Something went wrong',
  description = 'This screen could not be loaded. Nothing you entered was lost. Try again, and if it keeps happening, contact support.',
  onRetry,
  reference,
}: {
  title?: string;
  description?: string;
  onRetry?: () => void;
  reference?: string | undefined;
}) {
  return (
    <View accessibilityRole="alert" accessibilityLiveRegion="assertive" style={stateBox}>
      <Text variant="lg" bold accessibilityRole="header">
        {title}
      </Text>
      <Text color="textMuted">{description}</Text>
      {reference === undefined ? null : <Text color="textMuted">Reference: {reference}</Text>}
      {onRetry === undefined ? null : (
        <Button variant="secondary" onPress={onRetry}>
          Try again
        </Button>
      )}
    </View>
  );
}

export type { ViewProps };
