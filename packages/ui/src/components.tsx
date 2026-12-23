/**
 * Core components (T-110). Radix `Slot` gives `asChild` so a Button can render a router link
 * without nesting interactive elements. Styles live in styles.css; nothing sets inline styles.
 */
import { Slot } from '@radix-ui/react-slot';
import type { AnchorHTMLAttributes, ButtonHTMLAttributes, HTMLAttributes, ReactNode } from 'react';
import { cx } from './classnames.js';
import { SpinnerIcon } from './icons.js';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
  /** `sm` is 32px tall, for tables and cards only; everything else is 44px. */
  readonly size?: 'md' | 'sm';
  readonly asChild?: boolean;
  /**
   * True while the request this button started runs: the button is disabled, `aria-busy`, and
   * shows a spinner over its unchanged label (so it keeps its width and its accessible name).
   */
  readonly pending?: boolean;
}

export function Button({
  variant = 'primary',
  size = 'md',
  asChild = false,
  pending = false,
  className,
  type,
  children,
  disabled,
  ...rest
}: ButtonProps) {
  const Comp = asChild ? Slot : 'button';
  const busy = pending && !asChild;
  return (
    <Comp
      className={cx('ap-button', className)}
      data-variant={variant}
      {...(size === 'sm' ? { 'data-size': 'sm' } : {})}
      {...(busy ? { 'data-pending': '', 'aria-busy': true, disabled: true } : {})}
      {...(asChild ? {} : { type: type ?? 'button' })}
      {...(!busy && disabled !== undefined ? { disabled } : {})}
      {...rest}
    >
      {busy ? (
        <>
          <SpinnerIcon className="ap-button__spinner" />
          <span className="ap-button__label">{children}</span>
        </>
      ) : (
        children
      )}
    </Comp>
  );
}

/** A square icon-only button; `label` is required and is the accessible name. */
export function IconButton({
  label,
  icon,
  ...rest
}: Omit<ButtonProps, 'children' | 'asChild'> & {
  readonly label: string;
  readonly icon: ReactNode;
}) {
  return (
    <Button {...rest} className={cx('ap-button--icon', rest.className)}>
      {icon}
      <VisuallyHidden>{label}</VisuallyHidden>
    </Button>
  );
}

export function Card({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cx('ap-card', className)} {...rest} />;
}

export type BadgeTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger' | 'attention';

export function Badge({
  tone = 'neutral',
  className,
  ...rest
}: HTMLAttributes<HTMLSpanElement> & { readonly tone?: BadgeTone }) {
  return <span className={cx('ap-badge', className)} data-tone={tone} {...rest} />;
}

export function VisuallyHidden(props: HTMLAttributes<HTMLSpanElement>) {
  return <span className="ap-visually-hidden" {...props} />;
}

export function SkipLink({
  href,
  children,
  ...rest
}: AnchorHTMLAttributes<HTMLAnchorElement> & { readonly href: string }) {
  return (
    <a className="ap-skip-link" href={href} {...rest}>
      {children}
    </a>
  );
}

/** Placeholder block while content loads. Decorative, so hidden from assistive tech. */
export function Skeleton({
  className,
  shape = 'block',
  size = 'md',
  ...rest
}: HTMLAttributes<HTMLSpanElement> & {
  readonly shape?: 'line' | 'block' | 'circle';
  readonly size?: 'sm' | 'md' | 'lg';
}) {
  return (
    <span
      aria-hidden="true"
      className={cx('ap-skeleton', className)}
      data-shape={shape}
      data-size={size}
      {...rest}
    />
  );
}

export function LoadingState({ label = 'Loading' }: { readonly label?: string }) {
  return (
    <div className="ap-state" role="status" aria-live="polite">
      <VisuallyHidden>{label}</VisuallyHidden>
      <Skeleton />
      <Skeleton />
      <Skeleton />
    </div>
  );
}

export function EmptyState({
  id = 'empty-title',
  title,
  description,
  action,
}: {
  /** Heading id; give each one a unique value when two render on a page. */
  readonly id?: string;
  readonly title: string;
  readonly description: string;
  readonly action?: ReactNode;
}) {
  return (
    <section className="ap-state" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      <p>{description}</p>
      {action}
    </section>
  );
}

/** Error text is plain language and never includes the underlying exception message. */
export function ErrorState({
  title = 'Something went wrong',
  description = 'This page could not be loaded. Nothing you entered was lost. Try again, and if it keeps happening, contact support.',
  onRetry,
  reference,
}: {
  readonly title?: string;
  readonly description?: string;
  readonly onRetry?: () => void;
  readonly reference?: string | undefined;
}) {
  return (
    <section className="ap-state" role="alert">
      <h2>{title}</h2>
      <p>{description}</p>
      {reference ? <p>Reference: {reference}</p> : null}
      {onRetry ? (
        <Button variant="secondary" onClick={onRetry}>
          Try again
        </Button>
      ) : null}
    </section>
  );
}
