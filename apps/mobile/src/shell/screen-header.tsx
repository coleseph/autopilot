import { StyleSheet, Text, View } from 'react-native';
import { fontSize, useTheme } from '../ui';
import { AccountMenu } from './account-menu';
import { useOptionalSession } from './session-binding';

/**
 * The title row every section screen starts with (T-912 D3): the title, and the account entry once
 * a session is mounted above it. Section items use this instead of drawing their own title.
 */
export function ScreenHeader({ title }: { readonly title: string }) {
  const { colors } = useTheme();
  const session = useOptionalSession();
  return (
    <View style={styles.row}>
      <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>
        {title}
      </Text>
      {session === null ? null : <AccountMenu />}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { fontSize: fontSize.textXl, fontWeight: '600' },
});
