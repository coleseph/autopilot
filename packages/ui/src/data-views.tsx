/** Pagination, stat tiles and skeleton variants (T-719 sections 7.6, 7.7 and 7.11). */
import type { HTMLAttributes, ReactNode } from 'react';
import { LoadingState, Skeleton } from './components.js';
import { Grid } from './layout.js';

/** Cursor pagination: Previous and Next only (the API gives no cheap totals). */
export function Pagination({
  prevHref,
  nextHref,
  summary,
}: {
  readonly prevHref?: string | undefined;
  readonly nextHref?: string | undefined;
  readonly summary?: string;
}) {
  const side = (href: string | undefined, label: string) =>
    href ? (
      <a href={href}>{label}</a>
    ) : (
      <span aria-disabled="true" className="ap-pagination__off">
        {label}
      </span>
    );
  return (
    <nav aria-label="Pagination" className="ap-pagination">
      {side(prevHref, 'Previous')}
      {summary ? <span className="ap-pagination__summary">{summary}</span> : null}
      {side(nextHref, 'Next')}
    </nav>
  );
}

export function StatTile({
  label,
  value,
  href,
  delta,
}: {
  readonly label: string;
  readonly value: string;
  /** Makes the label a link; the tile itself is not one. */
  readonly href?: string;
  /** Includes the sample size when one matters (Insights must show it). */
  readonly delta?: {
    readonly text: string;
    readonly tone?: 'neutral' | 'success' | 'warning' | 'danger';
  };
}) {
  return (
    <div className="ap-stat">
      <dl>
        <dt>
          {href ? (
            <a className="ap-link-target" href={href}>
              {label}
            </a>
          ) : (
            label
          )}
        </dt>
        <dd>{value}</dd>
      </dl>
      {delta ? (
        <p className="ap-stat__delta" data-tone={delta.tone ?? 'neutral'}>
          {delta.text}
        </p>
      ) : null}
    </div>
  );
}

export function StatGroup({ children }: { readonly children: ReactNode }) {
  return <Grid min="12rem">{children}</Grid>;
}

export function SkeletonText({ lines = 3 }: { readonly lines?: number }) {
  return (
    <span aria-hidden="true" className="ap-skeleton-text">
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} shape="line" size={i === lines - 1 ? 'sm' : 'md'} />
      ))}
    </span>
  );
}

export function SkeletonCard() {
  return (
    <span aria-hidden="true" className="ap-skeleton-card">
      <Skeleton shape="line" size="md" />
      <Skeleton shape="line" size="sm" />
      <Skeleton shape="block" size="sm" />
    </span>
  );
}

export function SkeletonTable({
  rows = 5,
  columns = 4,
}: {
  readonly rows?: number;
  readonly columns?: number;
}) {
  return (
    <span aria-hidden="true" className="ap-skeleton-table" data-columns={columns}>
      {Array.from({ length: rows * columns }, (_, i) => (
        <Skeleton key={i} shape="line" size="sm" />
      ))}
    </span>
  );
}

export function SkeletonBoard({ columns = 4 }: { readonly columns?: number }) {
  return (
    <span aria-hidden="true" className="ap-skeleton-board">
      {Array.from({ length: columns }, (_, i) => (
        <span key={i} className="ap-skeleton-board__column">
          <Skeleton shape="line" size="md" />
          <SkeletonCard />
          <SkeletonCard />
        </span>
      ))}
    </span>
  );
}

/** A loading region: one status label, with the matching skeleton inside. */
export function LoadingRegion({
  label,
  children,
  ...rest
}: HTMLAttributes<HTMLDivElement> & { readonly label: string; readonly children: ReactNode }) {
  return (
    <div {...rest}>
      <LoadingState label={label} />
      {children}
    </div>
  );
}
