import { Link } from 'expo-router';
import { StyleSheet, View } from 'react-native';
import { MORE_SECTIONS, mobileHref } from '@autopilot/app-client/nav';
import { ScreenHeader } from '../../../shell/screen-header';
import { fontSize, minTarget, space, useTheme } from '../../../ui';

/** The More tab (T-912 D2): every section that has no tab, from the same list web's menu reads. */
export default function More() {
  const { colors } = useTheme();
  return (
    <View style={[styles.root, { backgroundColor: colors.bg }]}>
      <ScreenHeader title="More" />
      {MORE_SECTIONS.map((s) => (
        <Link
          key={s.slug}
          href={mobileHref(s.slug) as never}
          accessibilityRole="link"
          style={[styles.row, { color: colors.text, borderColor: colors.border }]}
        >
          {s.label}
        </Link>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, padding: space.space4, gap: space.space2 },
  row: {
    fontSize: fontSize.textMd,
    minHeight: minTarget(),
    paddingVertical: space.space3,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
});
