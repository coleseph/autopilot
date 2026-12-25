/**
 * Toasts (T-907 section 2). A bottom toast above the tab bar and the home indicator, announced to
 * screen readers, shown for at least 5 seconds, and never the only place an error is shown (as on
 * web). Without reduced motion it fades in; with it, it simply appears (D8).
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AccessibilityInfo, Animated, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useReducedMotion } from './accessibility';
import { Button, IconButton } from './button';
import { haptic } from './haptics';
import { AlertIcon, CheckIcon, CloseIcon, InfoIcon } from './icons';
import { Text } from './text';
import { useTheme } from './theme';
import { radius, space, type ColorName } from './tokens.gen';

export type ToastTone = 'info' | 'success' | 'danger';

export interface ToastInput {
  readonly tone: ToastTone;
  readonly title: string;
  readonly description?: string;
  readonly action?: { readonly label: string; readonly onAction: () => void };
}

type ToastFn = (toast: ToastInput) => void;

const ToastContext = createContext<ToastFn | null>(null);

export function useToast(): ToastFn {
  const fn = useContext(ToastContext);
  if (fn === null) throw new Error('useToast needs a ToastRegion above it');
  return fn;
}

const TONE: Record<ToastTone, { fg: ColorName; bg: ColorName; Icon: typeof InfoIcon }> = {
  info: { fg: 'toneInfoFg', bg: 'toneInfoBg', Icon: InfoIcon },
  success: { fg: 'toneSuccessFg', bg: 'toneSuccessBg', Icon: CheckIcon },
  danger: { fg: 'toneDangerFg', bg: 'toneDangerBg', Icon: AlertIcon },
};

export const TOAST_MIN_MS = 5000;

export function ToastView({
  toast,
  onClose,
}: {
  readonly toast: ToastInput;
  readonly onClose: () => void;
}) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const fade = useRef(new Animated.Value(reduced ? 1 : 0)).current;
  const t = TONE[toast.tone];
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(
      [toast.title, toast.description].filter(Boolean).join('. '),
    );
    if (toast.tone === 'success') void haptic('success');
    if (!reduced)
      Animated.timing(fade, { toValue: 1, duration: 160, useNativeDriver: true }).start();
  }, [toast, reduced, fade]);
  return (
    <Animated.View
      accessible
      accessibilityRole="alert"
      accessibilityLiveRegion={toast.tone === 'danger' ? 'assertive' : 'polite'}
      accessibilityLabel={[toast.title, toast.description].filter(Boolean).join('. ')}
      style={{
        opacity: fade,
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.space2,
        padding: space.space3,
        borderRadius: radius.radiusLg,
        backgroundColor: theme.colors[t.bg],
        borderWidth: 1,
        borderColor: theme.colors[t.fg],
      }}
    >
      <t.Icon color={t.fg} />
      <View style={{ flex: 1 }}>
        <Text bold color={t.fg}>
          {toast.title}
        </Text>
        {toast.description === undefined ? null : <Text color={t.fg}>{toast.description}</Text>}
      </View>
      {toast.action === undefined ? null : (
        <Button variant="ghost" size="sm" onPress={toast.action.onAction}>
          {toast.action.label}
        </Button>
      )}
      <IconButton label="Dismiss" icon={<CloseIcon color={t.fg} />} onPress={onClose} />
    </Animated.View>
  );
}

interface Item {
  readonly id: number;
  readonly toast: ToastInput;
}

export function ToastRegion({
  children,
  durationMs = TOAST_MIN_MS,
}: {
  readonly children: ReactNode;
  readonly durationMs?: number;
}) {
  const insets = useSafeAreaInsets();
  const [items, setItems] = useState<readonly Item[]>([]);
  const next = useRef(1);
  const close = useCallback((id: number) => {
    setItems((list) => list.filter((i) => i.id !== id));
  }, []);
  const show = useCallback<ToastFn>(
    (toast) => {
      const id = next.current++;
      setItems((list) => [...list.slice(-2), { id, toast }]);
      setTimeout(
        () => {
          close(id);
        },
        Math.max(durationMs, TOAST_MIN_MS),
      );
    },
    [close, durationMs],
  );
  const value = useMemo(() => show, [show]);
  return (
    <ToastContext.Provider value={value}>
      {children}
      <View
        pointerEvents="box-none"
        style={{
          position: 'absolute',
          left: space.space3,
          right: space.space3,
          bottom: insets.bottom + space.space6,
          gap: space.space2,
        }}
      >
        {items.map((i) => (
          <ToastView
            key={i.id}
            toast={i.toast}
            onClose={() => {
              close(i.id);
            }}
          />
        ))}
      </View>
    </ToastContext.Provider>
  );
}
