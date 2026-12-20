/**
 * Core components (T-110). Radix `Slot` gives `asChild` so a Button can render a router link
 * without nesting interactive elements. Styles live in styles.css; nothing sets inline styles.
 */
import { Slot } from '@radix-ui/react-slot';
import type { AnchorHTMLAttributes, ButtonHTMLAttributes, HTMLAttributes, ReactNode } from 'react';
import { cx } from './classnames.js';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: 'primary' | 'secondary' | 'danger';
  readonly asChild?: boolean;
}

export function Button({
  variant = 'primary',
  asChild = false,
  className,
  type,
  ...rest
}: ButtonProps) {
  const Comp = asChild ? Slot : 'button';
  return (
    <Comp
      className={cx('ap-button', className)}
      data-variant={variant}
      {...(asChild ? {} : { type: type ?? 'button' })}
      {...rest}
    />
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
export function Skeleton({ className, ...rest }: HTMLAttributes<HTMLSpanElement>) {
  return <span aria-hidden="true" className={cx('ap-skeleton', className)} {...rest} />;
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
  title,
  description,
  action,
}: {
  readonly title: string;
  readonly description: string;
  readonly action?: ReactNode;
}) {
  return (
    <section className="ap-state" aria-labelledby="empty-title">
      <h2 id="empty-title">{title}</h2>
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
