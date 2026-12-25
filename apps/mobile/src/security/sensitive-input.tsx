/**
 * The only text input allowed on the self-ID and answer-bank screens (T-911 R11, lint section 5).
 * The keyboard, its suggestions and the system autofill learn nothing from what is typed here.
 */
import { TextInput, type TextInputProps } from 'react-native';

/** The props a caller may not set, because they would let the keyboard or autofill keep data. */
type Fixed =
  'autoCorrect' | 'spellCheck' | 'autoComplete' | 'textContentType' | 'importantForAutofill';

export type SensitiveInputProps = Omit<TextInputProps, Fixed>;

export const SENSITIVE_INPUT_PROPS = {
  autoCorrect: false,
  spellCheck: false,
  autoComplete: 'off',
  textContentType: 'none',
  importantForAutofill: 'no',
} as const satisfies Partial<TextInputProps>;

/** React 19 passes `ref` as an ordinary prop, so it reaches the TextInput through the spread. */
export function SensitiveInput(props: SensitiveInputProps) {
  // The fixed props go last, so a cast caller cannot switch them back on.
  return <TextInput {...props} {...SENSITIVE_INPUT_PROPS} />;
}
