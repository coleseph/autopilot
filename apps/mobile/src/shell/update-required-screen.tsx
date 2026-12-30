import { Pressable, StyleSheet, Text, View } from 'react-native';
import { fontSize, minTarget, space, useTheme } from '../ui';

/**
 * The full-screen page shown once the server refuses this build with a 426 (T-914): what happened,
 * and the store link. Nothing else is on it, so nothing can be tapped that would call the API.
 */
export function UpdateRequiredScreen({
  storeUrl,
  openLink,
}: {
  /** The store page for this build; null when the build has none baked in, then only the words show. */
  readonly storeUrl: string | null;
  readonly openLink: (url: string) => void;
}) {
  const { colors } = useTheme();
  return (
    <View style={[styles.root, { backgroundColor: colors.bg }]}>
      <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>
        Update needed
      </Text>
      <Text style={[styles.body, { color: colors.textMuted }]}>
        This version of Autopilot is too old to keep working. Update it from the store to continue.
      </Text>
      {storeUrl === null ? null : (
        <Pressable
          accessibilityRole="link"
          accessibilityLabel="Open the store"
          onPress={() => {
            openLink(storeUrl);
          }}
          style={[styles.button, { backgroundColor: colors.primary }]}
        >
          <Text style={{ color: colors.onPrimary, fontSize: fontSize.textMd }}>Open the store</Text>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: space.space4,
    gap: space.space2,
  },
  title: { fontSize: fontSize.textXl, fontWeight: '600', textAlign: 'center' },
  body: { fontSize: fontSize.textMd, textAlign: 'center' },
  button: {
    minHeight: minTarget(),
    minWidth: minTarget(),
    paddingHorizontal: space.space4,
    justifyContent: 'center',
    borderRadius: 8,
  },
});
