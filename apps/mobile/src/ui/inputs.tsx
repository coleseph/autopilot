/**
 * Input, Textarea, Checkbox, RadioGroup, Switch and InlineStatus (T-907 section 2). Every control
 * reaches the platform's minimum target, names itself and reports its state to screen readers.
 */
import { useEffect, useState, type ReactNode } from 'react';
import {
  AccessibilityInfo,
  Pressable,
  Switch as NativeSwitch,
  TextInput,
  View,
  type TextInputProps,
} from 'react-native';
import { minTarget, useAppliedFontScale } from './accessibility';
import type { FieldControlProps } from './field';
import { haptic } from './haptics';
import { CheckIcon } from './icons';
import { Text } from './text';
import { useTheme } from './theme';
import { radius, space } from './tokens.gen';

export interface InputProps
  extends
    Omit<TextInputProps, 'style' | 'accessibilityHint' | 'accessibilityLabel'>,
    FieldControlProps {}

function useFocusBorder(invalid: boolean) {
  const theme = useTheme();
  const [focused, setFocused] = useState(false);
  const borderColor = invalid
    ? theme.colors.danger
    : focused
      ? theme.colors.focus
      : theme.colors.borderStrong;
  return { borderColor, borderWidth: focused ? 2 : 1, setFocused };
}

function TextControl({
  multiline,
  invalid = false,
  onFocus,
  onBlur,
  ...rest
}: InputProps & { readonly multiline: boolean }) {
  const theme = useTheme();
  const applied = useAppliedFontScale();
  const { borderColor, borderWidth, setFocused } = useFocusBorder(invalid);
  return (
    <TextInput
      allowFontScaling
      multiline={multiline}
      placeholderTextColor={theme.colors.textMuted}
      onFocus={(e) => {
        setFocused(true);
        onFocus?.(e);
      }}
      onBlur={(e) => {
        setFocused(false);
        onBlur?.(e);
      }}
      style={{
        minHeight: multiline ? minTarget() * 2 : minTarget(),
        borderColor,
        borderWidth,
        borderRadius: radius.radius,
        paddingHorizontal: space.space3,
        paddingVertical: space.space2,
        color: theme.colors.text,
        backgroundColor: theme.colors.raised,
        fontSize: 16 * applied,
        textAlignVertical: multiline ? 'top' : 'center',
      }}
      {...rest}
    />
  );
}

export const Input = (props: InputProps) => <TextControl {...props} multiline={false} />;
export const Textarea = (props: InputProps) => <TextControl {...props} multiline />;

interface ToggleProps {
  readonly label: string;
  readonly hint?: string;
  readonly checked: boolean;
  readonly onChange: (next: boolean) => void;
  readonly disabled?: boolean;
}

function Row({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string | undefined;
  children: ReactNode;
}) {
  return (
    <View
      style={{
        minHeight: minTarget(),
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.space3,
      }}
    >
      {children}
      <View style={{ flex: 1 }}>
        <Text>{label}</Text>
        {hint === undefined ? null : (
          <Text variant="sm" color="textMuted">
            {hint}
          </Text>
        )}
      </View>
    </View>
  );
}

const BOX = 24;

function Mark({ shape, on }: { shape: 'box' | 'dot'; on: boolean }) {
  const theme = useTheme();
  return (
    <View
      style={{
        width: BOX,
        height: BOX,
        borderRadius: shape === 'dot' ? radius.radiusPill : radius.radiusSm,
        borderWidth: 2,
        borderColor: on ? theme.colors.primary : theme.colors.borderStrong,
        backgroundColor: on && shape === 'box' ? theme.colors.primary : 'transparent',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {on && shape === 'box' ? <CheckIcon size={16} color="onPrimary" /> : null}
      {on && shape === 'dot' ? (
        <View
          style={{
            width: 10,
            height: 10,
            borderRadius: radius.radiusPill,
            backgroundColor: theme.colors.primary,
          }}
        />
      ) : null}
    </View>
  );
}

export function Checkbox({ label, hint, checked, onChange, disabled = false }: ToggleProps) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      {...(hint === undefined ? {} : { accessibilityHint: hint })}
      accessibilityState={{ checked, disabled }}
      disabled={disabled}
      onPress={() => {
        void haptic('selection');
        onChange(!checked);
      }}
    >
      <Row label={label} hint={hint}>
        <Mark shape="box" on={checked} />
      </Row>
    </Pressable>
  );
}

export function Switch({ label, hint, checked, onChange, disabled = false }: ToggleProps) {
  const theme = useTheme();
  return (
    <Row label={label} hint={hint}>
      <NativeSwitch
        accessibilityRole="switch"
        accessibilityLabel={label}
        {...(hint === undefined ? {} : { accessibilityHint: hint })}
        accessibilityState={{ checked, disabled }}
        value={checked}
        disabled={disabled}
        trackColor={{ true: theme.colors.primary, false: theme.colors.borderStrong }}
        onValueChange={(next) => {
          void haptic('selection');
          onChange(next);
        }}
      />
    </Row>
  );
}

export function RadioGroup({
  legend,
  options,
  value,
  onChange,
  error,
  hint,
}: {
  readonly legend: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
  readonly value: string | undefined;
  readonly onChange: (next: string) => void;
  readonly error?: string | undefined;
  readonly hint?: string;
}) {
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={legend} style={{ gap: space.space1 }}>
      <Text bold>{legend}</Text>
      {hint === undefined ? null : (
        <Text variant="sm" color="textMuted">
          {hint}
        </Text>
      )}
      {options.map((o) => {
        const selected = o.value === value;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="radio"
            accessibilityLabel={o.label}
            accessibilityState={{ selected, checked: selected }}
            onPress={() => {
              void haptic('selection');
              onChange(o.value);
            }}
          >
            <Row label={o.label} hint={undefined}>
              <Mark shape="dot" on={selected} />
            </Row>
          </Pressable>
        );
      })}
      {error === undefined ? null : (
        <Text variant="sm" color="danger" accessibilityLiveRegion="polite">
          {error}
        </Text>
      )}
    </View>
  );
}

/** A short status next to a control; screen readers hear it when it changes (a polite live region). */
export function InlineStatus({
  tone = 'neutral',
  children,
}: {
  readonly tone?: 'neutral' | 'success' | 'danger';
  readonly children?: string;
}) {
  useEffect(() => {
    if (children !== undefined && children !== '')
      AccessibilityInfo.announceForAccessibility(children);
  }, [children]);
  return (
    <Text
      variant="sm"
      color={tone === 'success' ? 'toneSuccessFg' : tone === 'danger' ? 'danger' : 'textMuted'}
      accessibilityLiveRegion="polite"
      accessibilityRole="text"
    >
      {children}
    </Text>
  );
}
