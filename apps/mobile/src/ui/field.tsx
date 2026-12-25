/**
 * Field, ErrorSummary and the form-error context (T-907 section 2). The label, hint and error are
 * linked to the control: the control is named by the label and describes itself with the hint and
 * the error, so a screen reader reads all three. Native has no `aria-invalid`, so the error text is
 * part of the control's hint and the border turns to the danger colour.
 */
import {
  Children,
  cloneElement,
  createContext,
  isValidElement,
  useContext,
  useEffect,
  useRef,
  type ComponentRef,
  type ReactElement,
} from 'react';
import { AccessibilityInfo, View } from 'react-native';
import { moveScreenReaderFocus } from './accessibility';
import { haptic } from './haptics';
import { Text } from './text';
import { space } from './tokens.gen';

/** Field errors by field name, so a `Field` with a `name` shows its own message. */
export const FormErrorsContext = createContext<Readonly<Record<string, string>>>({});

export const fieldId = (name: string): string => `field-${name}`;

export interface FieldControlProps {
  readonly accessibilityLabel?: string;
  readonly accessibilityHint?: string;
  readonly invalid?: boolean;
  readonly required?: boolean;
}

export function Field({
  name,
  label,
  hint,
  error,
  required = false,
  children,
}: {
  readonly name?: string;
  readonly label: string;
  readonly hint?: string;
  readonly error?: string | undefined;
  readonly required?: boolean;
  readonly children: ReactElement<FieldControlProps>;
}) {
  const fromForm = useContext(FormErrorsContext);
  const message = error ?? (name === undefined ? undefined : fromForm[name]);
  const described = [hint, message].filter(Boolean).join('. ');
  const only = Children.only(children);
  const control = isValidElement(only)
    ? cloneElement(only, {
        accessibilityLabel: required ? `${label}, required` : label,
        ...(described === '' ? {} : { accessibilityHint: described }),
        ...(message === undefined ? {} : { invalid: true }),
        ...(required ? { required: true } : {}),
      })
    : only;
  return (
    <View style={{ gap: space.space1 }}>
      <Text bold accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        {label}
        {required ? <Text color="textMuted"> (required)</Text> : null}
      </Text>
      {hint === undefined ? null : (
        <Text
          variant="sm"
          color="textMuted"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          {hint}
        </Text>
      )}
      {control}
      {message === undefined ? null : (
        <Text
          variant="sm"
          color="danger"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          {message}
        </Text>
      )}
    </View>
  );
}

/**
 * Lists what is wrong with a form. It announces itself, moves screen reader focus to itself and gives
 * the warning haptic when it appears or when `focusKey` changes (a new submit).
 */
export function ErrorSummary({
  errors,
  focusKey,
}: {
  readonly errors: readonly { readonly name?: string; readonly message: string }[];
  readonly focusKey?: unknown;
}) {
  const ref = useRef<ComponentRef<typeof View>>(null);
  const count = errors.length;
  const title = count === 1 ? 'Fix 1 problem' : `Fix ${String(count)} problems`;
  useEffect(() => {
    if (count === 0) return;
    void haptic('warning');
    AccessibilityInfo.announceForAccessibility(
      `${title}. ${errors.map((e) => e.message).join('. ')}`,
    );
    if (ref.current !== null) moveScreenReaderFocus(ref.current);
    // The announcement depends on the count and on a new submit, not on each message identity.
  }, [focusKey, count]);
  if (count === 0) return null;
  return (
    <View
      ref={ref}
      accessible
      accessibilityRole="alert"
      accessibilityLiveRegion="assertive"
      style={{ gap: space.space1 }}
    >
      <Text bold color="danger" accessibilityRole="header">
        {title}
      </Text>
      {errors.map((e, i) => (
        <Text key={`${e.name ?? 'form'}-${String(i)}`}>{`• ${e.message}`}</Text>
      ))}
    </View>
  );
}
