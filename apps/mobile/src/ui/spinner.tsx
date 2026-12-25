import { useEffect, useRef } from 'react';
import { Animated } from 'react-native';
import { useReducedMotion } from './accessibility';
import { SpinnerIcon } from './icons';
import type { ColorName } from './tokens.gen';

/** A turning spinner; under reduced motion it stays still (D8). Decorative: the control says it is busy. */
export function Spinner({ color = 'text', size = 20 }: { color?: ColorName; size?: number }) {
  const reduced = useReducedMotion();
  const turn = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (reduced) return undefined;
    const loop = Animated.loop(
      Animated.timing(turn, {
        toValue: 1,
        duration: 900,
        easing: (t: number) => t,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => {
      loop.stop();
    };
  }, [reduced, turn]);
  const rotate = turn.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
  return (
    <Animated.View style={{ transform: [{ rotate }] }} accessible={false}>
      <SpinnerIcon color={color} size={size} />
    </Animated.View>
  );
}
