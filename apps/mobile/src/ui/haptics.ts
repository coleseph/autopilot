/**
 * The only place the app touches the haptic engine (T-907 D9). Three cues, no more: `selection`
 * for a changed choice, `success` for a completed action, `warning` for an error summary. Plain
 * navigation never vibrates, and nothing fires while the system asks for reduced motion.
 */
import * as Haptics from 'expo-haptics';
import { AccessibilityInfo } from 'react-native';

export type HapticCue = 'selection' | 'success' | 'warning';

export async function haptic(cue: HapticCue): Promise<void> {
  try {
    if (await AccessibilityInfo.isReduceMotionEnabled()) return;
    if (cue === 'selection') await Haptics.selectionAsync();
    else
      await Haptics.notificationAsync(
        cue === 'success'
          ? Haptics.NotificationFeedbackType.Success
          : Haptics.NotificationFeedbackType.Warning,
      );
  } catch {
    // A device without a haptic engine is not an error worth showing.
  }
}
