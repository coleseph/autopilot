import { StyleSheet, Text, View } from 'react-native';
import { findSection, NAV_SECTIONS } from '@autopilot/app-client/nav';
import { space, fontSize, useTheme } from '../ui';

/**
 * What a section shows until its own item replaces it (T-912 D2): the title and the empty state the
 * web section already uses. Each section's route folder imports this and nothing else from here, so
 * a later item replaces only its own `index.tsx`.
 */
export function SectionPlaceholder({ slug }: { readonly slug: string }) {
  const { colors } = useTheme();
  const section = slug === 'today' ? NAV_SECTIONS[0] : findSection(slug);
  if (section === undefined) return null;
  return (
    <View style={[styles.root, { backgroundColor: colors.bg }]}>
      <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>
        {section.label}
      </Text>
      <Text style={[styles.body, { color: colors.textMuted }]}>{section.emptyTitle}</Text>
      <Text style={[styles.body, { color: colors.textMuted }]}>{section.emptyDescription}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, padding: space.space4, gap: space.space2 },
  title: { fontSize: fontSize.textXl, fontWeight: '600' },
  body: { fontSize: fontSize.textMd },
});
