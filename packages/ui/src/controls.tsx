/**
 * Form controls (T-719 section 7.2): native elements with one class each. They are 44px tall,
 * use --ap-border-strong, and show errors through `aria-invalid` (set by `Field`).
 */
import type {
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from 'react';
import { cx } from './classnames.js';

export function Input({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cx('ap-input', className)} {...rest} />;
}

export function Textarea({ className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cx('ap-textarea', className)} {...rest} />;
}

/** A native select; the chevron is a CSS background image. */
export function Select({ className, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={cx('ap-select', className)} {...rest} />;
}

interface ToggleProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  readonly label: string;
  readonly hint?: string;
}

export function Checkbox({ label, hint, className, ...rest }: ToggleProps) {
  return (
    <label className={cx('ap-check', className)}>
      <input type="checkbox" {...rest} />
      <span>
        {label}
        {hint ? <span className="ap-check__hint">{hint}</span> : null}
      </span>
    </label>
  );
}

/** A checkbox with role="switch", for settings toggles. */
export function Switch({ label, hint, className, ...rest }: ToggleProps) {
  return (
    <label className={cx('ap-check ap-check--switch', className)}>
      <input type="checkbox" role="switch" {...rest} />
      <span>
        {label}
        {hint ? <span className="ap-check__hint">{hint}</span> : null}
      </span>
    </label>
  );
}

export function RadioGroup({
  legend,
  name,
  options,
  value,
  defaultValue,
  error,
  hint,
}: {
  readonly legend: string;
  readonly name: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
  readonly value?: string;
  readonly defaultValue?: string;
  readonly error?: string | undefined;
  readonly hint?: ReactNode;
}) {
  const describedBy = [hint ? `${name}-hint` : null, error ? `${name}-error` : null]
    .filter(Boolean)
    .join(' ');
  return (
    <fieldset
      className="ap-radio-group"
      {...(describedBy ? { 'aria-describedby': describedBy } : {})}
      {...(error ? { 'aria-invalid': true } : {})}
    >
      <legend>{legend}</legend>
      {hint ? (
        <p className="ap-field__hint" id={`${name}-hint`}>
          {hint}
        </p>
      ) : null}
      {options.map((o) => (
        <label className="ap-check" key={o.value}>
          <input
            type="radio"
            name={name}
            value={o.value}
            {...(value === undefined ? {} : { checked: o.value === value, readOnly: true })}
            {...(defaultValue === undefined ? {} : { defaultChecked: o.value === defaultValue })}
          />
          <span>{o.label}</span>
        </label>
      ))}
      {error ? (
        <p className="ap-field__error" id={`${name}-error`}>
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}

/** A GET form of filters (shareable URLs, survives reload). Apply submits it. */
export function FilterBar({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <form method="get" role="search" aria-label={label} className="ap-filterbar">
      {children}
      <button type="submit" className="ap-button" data-variant="secondary">
        Apply
      </button>
    </form>
  );
}

/** A role="status" line beside a submit button: pending, saved or failed. Always rendered. */
export function InlineStatus({
  tone = 'neutral',
  children,
}: {
  readonly tone?: 'neutral' | 'success' | 'danger';
  readonly children?: ReactNode;
}) {
  return (
    <span role="status" className="ap-inline-status" data-tone={tone}>
      {children}
    </span>
  );
}
