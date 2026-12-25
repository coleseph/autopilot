import { useRef, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { fontSize, minTarget, space, useTheme } from '../ui';
import { useSession } from './session-binding';

/**
 * The account entry in a screen's header (T-912 D3): one tap opens a sheet with Sign out. Sign-out
 * runs once per tap and the sheet closes when it is done. The sheet is a system-style `Modal`
 * (T-907 D12); Android back closes it.
 */
export function AccountMenu() {
  const { colors } = useTheme();
  const { signOut } = useSession();
  const [open, setOpen] = useState(false);
  const signingOut = useRef(false);

  const onSignOut = () => {
    if (signingOut.current) return;
    signingOut.current = true;
    void signOut().finally(() => {
      signingOut.current = false;
      setOpen(false);
    });
  };

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Account menu"
        onPress={() => {
          setOpen(true);
        }}
        style={styles.target}
      >
        <Text style={{ color: colors.primary, fontSize: fontSize.textMd }}>Account</Text>
      </Pressable>
      <AccountSheet
        open={open}
        onSignOut={onSignOut}
        onClose={() => {
          setOpen(false);
        }}
      />
    </>
  );
}

function AccountSheet({
  open,
  onSignOut,
  onClose,
}: {
  readonly open: boolean;
  readonly onSignOut: () => void;
  readonly onClose: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onClose}>
      <View style={[styles.sheet, { backgroundColor: colors.raised, borderColor: colors.border }]}>
        <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>
          Account
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Sign out"
          onPress={onSignOut}
          style={styles.target}
        >
          <Text style={{ color: colors.danger, fontSize: fontSize.textMd }}>Sign out</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close"
          onPress={onClose}
          style={styles.target}
        >
          <Text style={{ color: colors.text, fontSize: fontSize.textMd }}>Close</Text>
        </Pressable>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  target: { minHeight: minTarget(), minWidth: minTarget(), justifyContent: 'center' },
  sheet: {
    marginTop: 'auto',
    padding: space.space4,
    gap: space.space2,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  title: { fontSize: fontSize.textXl, fontWeight: '600' },
});
