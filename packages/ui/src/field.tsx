'use client';

/**
 * Form field plumbing (T-719 section 7.2). `Field` wires one control to its label, hint and error
 * (`aria-describedby`, `aria-invalid`, `required`). Inside an `ActionForm` a field with a `name`
 * picks its error from the form's last result, so a page never threads error state by hand.
 */
import {
  Children,
  cloneElement,
  createContext,
  isValidElement,
  useContext,
  useEffect,
  useId,
  useRef,
  type ReactElement,
  type ReactNode,
} from 'react';
import { cx } from './classnames.js';

export const FormErrorsContext = createContext<Readonly<Record<string, string>>>({});

/** The id a named field's control gets, so an error summary can link to it. */
export const fieldId = (name: string): string => `field-${name}`;

export function Field({
  name,
  label,
  hint,
  error,
  required = false,
  className,
  children,
}: {
  readonly name?: string;
  readonly label: string;
  readonly hint?: string;
  readonly error?: string | undefined;
  readonly required?: boolean;
  readonly className?: string;
  /** Exactly one control (Input, Textarea, Select). */
  readonly children: ReactElement;
}) {
  const auto = useId().replaceAll(':', '');
  const fromForm = useContext(FormErrorsContext);
  const id = name === undefined ? `field-${auto}` : fieldId(name);
  const message = error ?? (name === undefined ? undefined : fromForm[name]);
  const describedBy =
    [hint ? `${id}-hint` : null, message ? `${id}-error` : null].filter(Boolean).join(' ') ||
    undefined;
  // `toArray`, not `Children.only`: a server page's child may arrive as a lazy reference, which only
  // the former resolves (the latter throws, and the page fails after a navigation).
  const [only, ...others] = Children.toArray(children);
  if (only === undefined || others.length > 0) throw new Error('Field takes exactly one control');
  const control = isValidElement(only)
    ? cloneElement(only as ReactElement<Record<string, unknown>>, {
        id,
        ...(name === undefined ? {} : { name }),
        ...(describedBy ? { 'aria-describedby': describedBy } : {}),
        ...(message ? { 'aria-invalid': true } : {}),
        ...(required ? { required: true } : {}),
      })
    : only;
  return (
    <div className={cx('ap-field', className)} data-invalid={message ? '' : undefined}>
      <label className="ap-field__label" htmlFor={id}>
        {label}
        {required ? <span className="ap-field__required"> (required)</span> : null}
      </label>
      {hint ? (
        <p className="ap-field__hint" id={`${id}-hint`}>
          {hint}
        </p>
      ) : null}
      {control}
      {message ? (
        <p className="ap-field__error" id={`${id}-error`}>
          {message}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Shown after a failed submit: "Fix N fields" with a link to each invalid field (WCAG 3.3.1).
 * It takes focus when it appears, and again whenever `focusKey` changes (a new failed result).
 */
export function ErrorSummary({
  errors,
  focusKey,
}: {
  readonly errors: readonly { readonly name?: string; readonly message: string }[];
  readonly focusKey?: unknown;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, [focusKey]);
  if (errors.length === 0) return null;
  return (
    <div className="ap-error-summary" role="alert" tabIndex={-1} ref={ref}>
      <h2>{errors.length === 1 ? 'Fix 1 problem' : `Fix ${String(errors.length)} problems`}</h2>
      <ul>
        {errors.map((e, i) => (
          <li key={`${e.name ?? 'form'}-${String(i)}`}>
            {e.name ? <a href={`#${fieldId(e.name)}`}>{e.message}</a> : e.message}
          </li>
        ))}
      </ul>
    </div>
  );
}

export type { ReactNode };
