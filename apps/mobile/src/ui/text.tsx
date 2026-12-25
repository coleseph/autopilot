/**
 * Text in the theme's colours and type scale (T-907 D6). Font scaling stays on; only dense chrome
 * (badges, tab labels, the board column header) stops growing at 2x, and body text never does.
 */
import type { ComponentRef, Ref } from 'react';
import { Platform, Text as NativeText, type TextProps as NativeTextProps } from 'react-native';
import { DENSE_TEXT_MAX_MULTIPLIER, useAppliedFontScale } from './accessibility';
import { useTheme } from './theme';
import { fontSize, fonts, type ColorName } from './tokens.gen';

export type TextVariant = 'xs' | 'sm' | 'body' | 'lg' | 'title' | 'display';

const SIZE: Record<TextVariant, number> = {
  xs: fontSize.textXs,
  sm: fontSize.textSm,
  body: fontSize.textMd,
  lg: fontSize.textLg,
  title: fontSize.textXl,
  display: fontSize.text2xl,
};

export interface TextProps extends NativeTextProps {
  readonly variant?: TextVariant;
  readonly color?: ColorName;
  readonly bold?: boolean;
  readonly mono?: boolean;
  /** Dense chrome caps its growth at 2x; body text must not set this. */
  readonly dense?: boolean;
  readonly ref?: Ref<ComponentRef<typeof NativeText>>;
}

export function Text({
  variant = 'body',
  color = 'text',
  bold = false,
  mono = false,
  dense = false,
  style,
  ...rest
}: TextProps) {
  const theme = useTheme();
  const applied = useAppliedFontScale();
  const family = (mono ? fonts.fontMono : fonts.font)[Platform.OS === 'ios' ? 'ios' : 'android'];
  return (
    <NativeText
      allowFontScaling
      {...(dense ? { maxFontSizeMultiplier: DENSE_TEXT_MAX_MULTIPLIER } : {})}
      style={[
        {
          color: theme.colors[color],
          fontFamily: family,
          fontSize:
            SIZE[variant] * (dense ? Math.min(applied, DENSE_TEXT_MAX_MULTIPLIER) : applied),
          fontWeight: bold ? '600' : '400',
        },
        style,
      ]}
      {...rest}
    />
  );
}
