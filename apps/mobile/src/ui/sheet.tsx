/**
 * The bottom sheet and the system alert (T-907 D12, section 2). `Sheet` is React Native's `Modal`:
 * the native page sheet on iOS (swipe to dismiss) and a bottom-anchored panel on Android, sliding in
 * unless the system asks for reduced motion. Its title is a header and screen reader focus moves to
 * it when it opens. Android back closes it. `ConfirmDialog` is `Alert.alert`: the system's own
 * yes-or-no question, fully accessible.
 */
import { useEffect, useRef, type ComponentRef, type ReactNode, type RefObject } from 'react';
import type { Text as NativeText } from 'react-native';
import {
  AccessibilityInfo,
  Alert,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useReducedMotion } from './accessibility';
import { Button } from './button';
import { Text } from './text';
import { useTheme } from './theme';
import { radius, space } from './tokens.gen';

function Panel({
  title,
  closeLabel,
  onClose,
  headingRef,
  fill,
  children,
}: {
  readonly title: string;
  readonly closeLabel: string;
  readonly onClose: () => void;
  readonly headingRef: RefObject<ComponentRef<typeof NativeText> | null>;
  readonly fill: boolean;
  readonly children: ReactNode;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <Pressable
      accessible={false}
      style={{
        maxHeight: '90%',
        backgroundColor: theme.colors.raised,
        borderTopLeftRadius: radius.radiusLg,
        borderTopRightRadius: radius.radiusLg,
        padding: space.space3,
        paddingBottom: space.space3 + insets.bottom,
        gap: space.space3,
        ...(fill ? { flex: 1 } : {}),
      }}
    >
      <Text ref={headingRef} variant="lg" bold accessibilityRole="header">
        {title}
      </Text>
      <ScrollView contentContainerStyle={{ gap: space.space3 }}>{children}</ScrollView>
      <Button variant="secondary" onPress={onClose}>
        {closeLabel}
      </Button>
    </Pressable>
  );
}

export function Sheet({
  visible,
  title,
  onClose,
  closeLabel = 'Close',
  children,
}: {
  readonly visible: boolean;
  readonly title: string;
  readonly onClose: () => void;
  readonly closeLabel?: string;
  readonly children: ReactNode;
}) {
  const reduced = useReducedMotion();
  const heading = useRef<ComponentRef<typeof NativeText>>(null);
  useEffect(() => {
    if (visible && heading.current !== null)
      AccessibilityInfo.sendAccessibilityEvent(heading.current, 'focus');
  }, [visible]);
  const ios = Platform.OS === 'ios';
  return (
    <Modal
      visible={visible}
      transparent={!ios}
      animationType={reduced ? 'none' : 'slide'}
      {...(ios ? { presentationStyle: 'pageSheet' as const } : {})}
      onRequestClose={onClose}
    >
      <Pressable
        accessible={false}
        onPress={onClose}
        style={{
          flex: 1,
          justifyContent: 'flex-end',
          backgroundColor: ios ? undefined : '#00000066',
        }}
      >
        <Panel
          title={title}
          closeLabel={closeLabel}
          onClose={onClose}
          headingRef={heading}
          fill={ios}
        >
          {children}
        </Panel>
      </Pressable>
    </Modal>
  );
}

/** A sheet with a title and content: web's Dialog. */
export const Dialog = Sheet;

/** The padded content area of a dialog. */
export function DialogPanel({ children }: { readonly children: ReactNode }) {
  return <View style={{ gap: space.space3 }}>{children}</View>;
}

/**
 * Asks a yes-or-no question with the system alert and resolves with the answer. A destructive
 * confirm button is drawn in the system's destructive style. Dismissing the alert answers no.
 */
export function ConfirmDialog(options: {
  readonly title: string;
  readonly message?: string;
  readonly confirmLabel: string;
  readonly cancelLabel?: string;
  readonly destructive?: boolean;
}): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      options.title,
      options.message,
      [
        {
          text: options.cancelLabel ?? 'Cancel',
          style: 'cancel',
          onPress: () => {
            resolve(false);
          },
        },
        {
          text: options.confirmLabel,
          style: options.destructive === true ? 'destructive' : 'default',
          onPress: () => {
            resolve(true);
          },
        },
      ],
      {
        cancelable: true,
        onDismiss: () => {
          resolve(false);
        },
      },
    );
  });
}
