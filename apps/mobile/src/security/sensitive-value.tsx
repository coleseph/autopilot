/**
 * How the app shows an S2 answer-bank value or an S3 value (T-911 R5, R6, R7). It is masked until
 * the user taps Reveal, masks again REMASK_MS after the reveal (scrolling does not extend it) and
 * at once when the app leaves the foreground. While it is on screen, screenshots and recordings
 * are blocked (Android FLAG_SECURE; iOS 13+ hides the content), and a screenshot that gets through
 * re-masks it. An S3 value can be copied only while revealed.
 */
import { usePreventScreenCapture, useScreenshotListener } from 'expo-screen-capture';
import { useEffect, useId, useRef, useState } from 'react';
import { AppState, Pressable, View } from 'react-native';
import { Text } from '../ui/text';
import { sensitiveClipboard } from './clipboard';

export const REMASK_MS = 120_000;
export const MASK = '••••';

export interface SensitiveValueProps {
  /** The field's name, shown beside the value; never the value itself. */
  readonly label: string;
  readonly value: string;
  readonly level: 'S2' | 'S3';
  /** Shows a Copy button: always for S2, only while revealed for S3. */
  readonly copyable?: boolean;
  /** Starts revealed, for a value the person has just asked for (after a step-up). */
  readonly startRevealed?: boolean;
  /** Called every time the value goes back to hidden, so the screen can drop its copy of it. */
  readonly onHide?: () => void;
}

function useRevealed(
  initial: boolean,
  onHide: (() => void) | undefined,
): readonly [boolean, (on: boolean) => void] {
  const [revealed, setRevealed] = useState(initial);
  const was = useRef(initial);
  const hide = useRef(onHide);
  hide.current = onHide;
  useEffect(() => {
    if (was.current && !revealed) hide.current?.();
    was.current = revealed;
  }, [revealed]);
  useEffect(() => {
    if (!revealed) return;
    const timer = setTimeout(() => {
      setRevealed(false);
    }, REMASK_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [revealed]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') setRevealed(false);
    });
    return () => {
      sub.remove();
    };
  }, []);
  return [revealed, setRevealed];
}

export function SensitiveValue({
  label,
  value,
  level,
  copyable = false,
  startRevealed = false,
  onHide,
}: SensitiveValueProps) {
  const [revealed, setRevealed] = useRevealed(startRevealed, onHide);
  const [notice, setNotice] = useState<string | null>(null);
  // A key per instance, so one value leaving the screen never lifts another's block.
  usePreventScreenCapture(`sensitive-value-${useId()}`);
  useScreenshotListener(() => {
    setRevealed(false);
    setNotice('Screenshot taken. The value was hidden again.');
  });

  const canCopy = copyable && (level === 'S2' || revealed);
  const copy = () => {
    void sensitiveClipboard()
      .copy(value)
      .then((ok) => {
        setNotice(ok ? 'Copied. It clears in 2 minutes.' : 'Could not copy.');
      })
      .catch(() => {
        setNotice('Could not copy.');
      });
  };

  return (
    <View>
      <Text bold>{label}</Text>
      <Text accessibilityLabel={revealed ? undefined : `${label}, hidden`}>
        {revealed ? value : MASK}
      </Text>
      <Pressable
        accessibilityRole="button"
        onPress={() => {
          setRevealed(!revealed);
        }}
      >
        <Text color="primary" bold>
          {revealed ? 'Hide' : 'Reveal'}
        </Text>
      </Pressable>
      {canCopy ? (
        <Pressable accessibilityRole="button" onPress={copy}>
          <Text color="primary" bold>
            Copy
          </Text>
        </Pressable>
      ) : null}
      {notice !== null ? <Text accessibilityLiveRegion="polite">{notice}</Text> : null}
    </View>
  );
}
