/**
 * Button and IconButton (T-907 section 2). A `Pressable` that reaches the platform's minimum target
 * (44 pt iOS, 48 dp Android) with hit slop when drawn smaller, and tells screen readers its role,
 * name and state.
 */
import type { ReactNode } from 'react';
import { Pressable, View, type PressableProps } from 'react-native';
import { hitSlopFor, minTarget } from './accessibility';
import { Spinner } from './spinner';
import { Text } from './text';
import { useTheme } from './theme';
import { radius, space, type ColorName } from './tokens.gen';

export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost';

export interface ButtonProps extends Omit<PressableProps, 'children' | 'style'> {
  readonly variant?: ButtonVariant;
  /** `sm` is drawn 32 tall for cards and lists; its hit slop still reaches the platform minimum. */
  readonly size?: 'md' | 'sm';
  /** True while the request this button started runs: disabled, busy, with the label kept for its name. */
  readonly pending?: boolean;
  readonly children: string;
}

export const BUTTON_SM_HEIGHT = 32;
const SM_HEIGHT = BUTTON_SM_HEIGHT;

const palette = (
  variant: ButtonVariant,
): { bg: ColorName | null; fg: ColorName; border: ColorName | null } => {
  switch (variant) {
    case 'primary':
      return { bg: 'primary', fg: 'onPrimary', border: null };
    case 'danger':
      return { bg: 'danger', fg: 'onPrimary', border: null };
    case 'secondary':
      return { bg: null, fg: 'text', border: 'borderStrong' };
    default:
      return { bg: null, fg: 'primary', border: null };
  }
};

function Face({
  variant,
  size,
  pending,
  disabled,
  pressed,
  label,
}: {
  variant: ButtonVariant;
  size: 'md' | 'sm';
  pending: boolean;
  disabled: boolean;
  pressed: boolean;
  label: ReactNode;
}) {
  const theme = useTheme();
  const p = palette(variant);
  const bg = p.bg === null ? undefined : theme.colors[p.bg];
  return (
    <View
      style={{
        minHeight: size === 'sm' ? SM_HEIGHT : minTarget(),
        paddingHorizontal: size === 'sm' ? space.space2 : space.space3,
        borderRadius: radius.radius,
        borderWidth: p.border === null ? 0 : 1,
        borderColor: p.border === null ? 'transparent' : theme.colors[p.border],
        ...(bg === undefined ? {} : { backgroundColor: bg }),
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: space.space2,
        opacity: disabled ? 0.5 : pressed ? 0.85 : 1,
      }}
    >
      {pending ? <Spinner color={p.fg} /> : null}
      <Text color={p.fg} bold style={{ flexShrink: 1 }}>
        {label}
      </Text>
    </View>
  );
}

export function Button({
  variant = 'primary',
  size = 'md',
  pending = false,
  disabled,
  children,
  accessibilityLabel,
  accessibilityState,
  ...rest
}: ButtonProps) {
  const off = pending || disabled === true;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? children}
      accessibilityState={{ ...accessibilityState, disabled: off, busy: pending }}
      disabled={off}
      hitSlop={size === 'sm' ? hitSlopFor(minTarget(), SM_HEIGHT) : undefined}
      {...rest}
    >
      {({ pressed }) => (
        <Face
          variant={variant}
          size={size}
          pending={pending}
          disabled={off}
          pressed={pressed}
          label={children}
        />
      )}
    </Pressable>
  );
}

export const ICON_BUTTON_BOX = 32;
const ICON_BOX = ICON_BUTTON_BOX;

/** A square icon-only button. `label` is required: it is the accessible name. */
export function IconButton({
  label,
  icon,
  disabled,
  pending = false,
  variant = 'ghost',
  ...rest
}: Omit<PressableProps, 'children' | 'style' | 'accessibilityLabel'> & {
  readonly label: string;
  readonly icon: ReactNode;
  readonly pending?: boolean;
  readonly variant?: ButtonVariant;
}) {
  const theme = useTheme();
  const p = palette(variant);
  const off = pending || disabled === true;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: off, busy: pending }}
      disabled={off}
      hitSlop={hitSlopFor(ICON_BOX, ICON_BOX)}
      {...rest}
    >
      {({ pressed }) => (
        <View
          style={{
            width: ICON_BOX,
            height: ICON_BOX,
            borderRadius: radius.radius,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: p.bg === null ? undefined : theme.colors[p.bg],
            opacity: off ? 0.5 : pressed ? 0.85 : 1,
          }}
        >
          {pending ? <Spinner color={p.fg} /> : icon}
        </View>
      )}
    </Pressable>
  );
}
