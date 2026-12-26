/**
 * The one text input of the answers screens (T-923, T-911 R11). It is a SensitiveInput, so the
 * keyboard, its suggestions and the system autofill learn nothing from it, dressed like the other
 * form inputs and named by a `Field`. Nothing on these screens may use a bare TextInput (lint).
 */
import { useState } from 'react';
import { SensitiveInput } from '../security/sensitive-input';
import type { FieldControlProps } from '../ui';
import { minTarget, radius, space, useAppliedFontScale, useTheme } from '../ui';

export interface AnswerInputProps extends FieldControlProps {
  readonly value: string;
  readonly onChangeText: (next: string) => void;
  readonly multiline?: boolean;
  readonly maxLength?: number;
  readonly placeholder?: string;
  readonly testID?: string;
}

export function AnswerInput({
  value,
  onChangeText,
  multiline = false,
  invalid = false,
  accessibilityLabel,
  accessibilityHint,
  ...rest
}: AnswerInputProps) {
  const theme = useTheme();
  const applied = useAppliedFontScale();
  const [focused, setFocused] = useState(false);
  const borderColor = invalid
    ? theme.colors.danger
    : focused
      ? theme.colors.focus
      : theme.colors.borderStrong;
  return (
    <SensitiveInput
      allowFontScaling
      value={value}
      onChangeText={onChangeText}
      multiline={multiline}
      onFocus={() => {
        setFocused(true);
      }}
      onBlur={() => {
        setFocused(false);
      }}
      placeholderTextColor={theme.colors.textMuted}
      {...(accessibilityLabel === undefined ? {} : { accessibilityLabel })}
      {...(accessibilityHint === undefined ? {} : { accessibilityHint })}
      {...(rest.maxLength === undefined ? {} : { maxLength: rest.maxLength })}
      {...(rest.placeholder === undefined ? {} : { placeholder: rest.placeholder })}
      {...(rest.testID === undefined ? {} : { testID: rest.testID })}
      style={{
        minHeight: multiline ? minTarget() * 3 : minTarget(),
        borderColor,
        borderWidth: focused ? 2 : 1,
        borderRadius: radius.radius,
        paddingHorizontal: space.space3,
        paddingVertical: space.space2,
        color: theme.colors.text,
        backgroundColor: theme.colors.raised,
        fontSize: 16 * applied,
        textAlignVertical: multiline ? 'top' : 'center',
      }}
    />
  );
}
