/**
 * Layout helpers and page composition (T-719 sections 4 and 6). Server components; variants are
 * data attributes styled in css/layout.css, never inline styles.
 */
import type { HTMLAttributes, ReactNode } from 'react';
import { cx } from './classnames.js';
import { ChevronLeftIcon } from './icons.js';

/** The page container: max width and the content padding. */
export function Page({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cx('ap-page', className)} {...rest} />;
}

export function Grid({
  min = '16rem',
  className,
  ...rest
}: HTMLAttributes<HTMLDivElement> & { readonly min?: '12rem' | '16rem' | '20rem' }) {
  return <div className={cx('ap-grid', className)} data-min={min} {...rest} />;
}

export function Stack({
  gap = '3',
  className,
  ...rest
}: HTMLAttributes<HTMLDivElement> & { readonly gap?: '2' | '3' | '4' }) {
  return <div className={cx('ap-stack', className)} data-gap={gap} {...rest} />;
}

/** A wrapping row of buttons or badges. */
export function Cluster({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cx('ap-cluster', className)} {...rest} />;
}

/**
 * The page's only h1, with an optional description, actions (the first is the primary action)
 * and a back link above the title. Below 48rem the actions wrap under the title.
 */
export function PageHeader({
  title,
  description,
  actions,
  back,
}: {
  readonly title: string;
  readonly description?: string;
  readonly actions?: ReactNode;
  readonly back?: { readonly href: string; readonly label: string };
}) {
  return (
    <header className="ap-page-header">
      {back ? (
        <a className="ap-page-header__back" href={back.href}>
          <ChevronLeftIcon />
          {back.label}
        </a>
      ) : null}
      <div className="ap-page-header__row">
        <div className="ap-page-header__text">
          <h1>{title}</h1>
          {description ? <p>{description}</p> : null}
        </div>
        {actions ? <Cluster className="ap-page-header__actions">{actions}</Cluster> : null}
      </div>
    </header>
  );
}

/** An h2 with an optional description and actions; sections are spaced by --ap-space-5. */
export function Section({
  id,
  title,
  description,
  actions,
  children,
}: {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section className="ap-section" aria-labelledby={id}>
      <div className="ap-section__head">
        <div>
          <h2 id={id}>{title}</h2>
          {description ? <p>{description}</p> : null}
        </div>
        {actions ? <Cluster>{actions}</Cluster> : null}
      </div>
      {children}
    </section>
  );
}
