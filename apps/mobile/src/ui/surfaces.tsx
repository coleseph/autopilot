/** Card and Badge (T-907 section 2). */
import type { ReactNode } from 'react';
import { View, type ViewProps } from 'react-native';
import { Text } from './text';
import { useTheme } from './theme';
import { radius, space, type ColorName } from './tokens.gen';

export function Card({ style, ...rest }: ViewProps) {
  const theme = useTheme();
  const shadow = theme.shadows.shadow1;
  return (
    <View
      style={[
        {
          backgroundColor: theme.colors.raised,
          borderRadius: radius.radiusLg,
          borderWidth: 1,
          borderColor: theme.colors.border,
          padding: space.space3,
          ...(shadow === undefined ? {} : { boxShadow: shadow }),
        },
        style,
      ]}
      {...rest}
    />
  );
}

export type BadgeTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger' | 'attention';

const TONES: Record<BadgeTone, { fg: ColorName; bg: ColorName }> = {
  neutral: { fg: 'toneNeutralFg', bg: 'toneNeutralBg' },
  info: { fg: 'toneInfoFg', bg: 'toneInfoBg' },
  success: { fg: 'toneSuccessFg', bg: 'toneSuccessBg' },
  warning: { fg: 'toneWarningFg', bg: 'toneWarningBg' },
  danger: { fg: 'toneDangerFg', bg: 'toneDangerBg' },
  attention: { fg: 'text', bg: 'highlight' },
};

/** A short status label. Its text is dense chrome, so it stops growing at 2x (D6). */
export function Badge({ tone = 'neutral', children }: { tone?: BadgeTone; children: ReactNode }) {
  const theme = useTheme();
  const t = TONES[tone];
  return (
    <View
      style={{
        alignSelf: 'flex-start',
        backgroundColor: theme.colors[t.bg],
        borderRadius: radius.radiusPill,
        paddingHorizontal: space.space2,
        paddingVertical: space.space1 / 2,
      }}
    >
      <Text variant="xs" bold dense color={t.fg}>
        {children}
      </Text>
    </View>
  );
}
