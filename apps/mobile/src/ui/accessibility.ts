/**
 * Text scale, reduced motion and touch targets (T-907 D6 to D8).
 */
import { useEffect, useState } from 'react';
import { AccessibilityInfo, PixelRatio, Platform, useWindowDimensions } from 'react-native';

/** The smallest touch target: 44 pt on iOS and 48 dp on Android (D7). */
export const MIN_TARGET_IOS = 44;
export const MIN_TARGET_ANDROID = 48;

export function minTarget(os: string = Platform.OS): number {
  return os === 'android' ? MIN_TARGET_ANDROID : MIN_TARGET_IOS;
}

/**
 * The `hitSlop` that grows a control drawn at `width` by `height` to the minimum target, split over
 * both sides. A control already large enough gets none.
 */
export function hitSlopFor(
  width: number,
  height: number,
  os: string = Platform.OS,
): { top: number; bottom: number; left: number; right: number } {
  const min = minTarget(os);
  const x = Math.max(0, Math.ceil((min - width) / 2));
  const y = Math.max(0, Math.ceil((min - height) / 2));
  return { top: y, bottom: y, left: x, right: x };
}

/** Text that is dense chrome (badges, tab labels, the board column header) stops growing at 2x (D6). */
export const DENSE_TEXT_MAX_MULTIPLIER = 2;

/** The user's text scale: 1 at the default, 2 at 200%. Re-read when the system setting changes. */
export function useFontScale(): number {
  const { fontScale } = useWindowDimensions();
  return fontScale > 0 ? fontScale : PixelRatio.getFontScale();
}

/** True while the system asks for less motion; sheets, toasts and the pager then skip animation (D8). */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    let live = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((on) => {
      if (live) setReduced(on);
    });
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduced);
    return () => {
      live = false;
      sub.remove();
    };
  }, []);
  return reduced;
}
