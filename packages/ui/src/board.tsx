/**
 * Board (T-719 section 7.5): columns of cards for work that moves through stages. At 64rem and up
 * the columns sit side by side; below that the board scrolls sideways, and on a phone each column
 * is a collapsible <details> (closed when empty). A card moves by its "Move to..." control (a
 * server action limited to transitions the state machine allows), never by drag and drop.
 */
import type { ReactNode } from 'react';
import { Badge, type BadgeTone } from './components.js';

export interface BoardColumn {
  readonly id: string;
  readonly title: string;
  readonly tone?: BadgeTone;
  readonly count: number;
  readonly children: ReactNode;
}

export function Board({
  label,
  columns,
}: {
  readonly label: string;
  readonly columns: readonly BoardColumn[];
}) {
  return (
    <div className="ap-board" role="region" aria-label={label} tabIndex={0}>
      {columns.map((c) => (
        <details key={c.id} className="ap-board__column" open={c.count > 0}>
          <summary>
            <h2 id={`board-${c.id}`}>{c.title}</h2>
            <Badge {...(c.tone ? { tone: c.tone } : {})}>{String(c.count)}</Badge>
          </summary>
          <ul aria-labelledby={`board-${c.id}`} className="ap-board__cards">
            {c.children}
          </ul>
        </details>
      ))}
    </div>
  );
}

/** One card: only the title is a link; `actions` holds the Move to... control. */
export function BoardCard({
  href,
  title,
  subtitle,
  meta,
  status,
  actions,
}: {
  readonly href: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly meta?: ReactNode;
  readonly status?: ReactNode;
  readonly actions?: ReactNode;
}) {
  return (
    <li>
      <article className="ap-board__card">
        <h3>
          <a href={href}>{title}</a>
        </h3>
        {subtitle ? <p className="ap-board__subtitle">{subtitle}</p> : null}
        {meta || status ? (
          <div className="ap-board__meta">
            {status}
            {meta}
          </div>
        ) : null}
        {actions ? <div className="ap-board__actions">{actions}</div> : null}
      </article>
    </li>
  );
}
