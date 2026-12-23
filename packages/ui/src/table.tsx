/**
 * DataTable (T-719 section 7.4): a native table in a focusable scroll region, with a caption,
 * a sticky header and server-side sorting through links. Row actions are buttons or links in
 * cells; whole-row click targets are not used (they hide the link from assistive tech).
 */
import type { ReactNode } from 'react';
import { VisuallyHidden } from './components.js';
import { cx } from './classnames.js';

export interface Column<Row> {
  readonly key: string;
  readonly header: string;
  readonly cell: (row: Row) => ReactNode;
  readonly align?: 'start' | 'end';
  readonly sortable?: boolean;
  readonly width?: 'auto' | 'min' | 'grow';
}

export type SortDir = 'asc' | 'desc';

export function DataTable<Row>({
  id,
  caption,
  hideCaption = false,
  columns,
  rows,
  rowKey,
  sort,
  sortHref,
  empty,
}: {
  /** Unique id; the scroll region is labelled by the caption through it. */
  readonly id: string;
  readonly caption: string;
  readonly hideCaption?: boolean;
  readonly columns: readonly Column<Row>[];
  readonly rows: readonly Row[];
  readonly rowKey: (row: Row) => string;
  readonly sort?: { readonly key: string; readonly dir: SortDir };
  /** The URL that sorts by `key` in `dir`; keeps the other query parameters. */
  readonly sortHref?: (key: string, dir: SortDir) => string;
  readonly empty: ReactNode;
}) {
  if (rows.length === 0) return <>{empty}</>;
  const captionId = `${id}-caption`;
  return (
    <div className="ap-table" role="region" aria-labelledby={captionId} tabIndex={0}>
      <table>
        <caption id={captionId} className={cx(hideCaption && 'ap-visually-hidden')}>
          {caption}
        </caption>
        <thead>
          <tr>
            {columns.map((c) => {
              const active = sort?.key === c.key;
              const next: SortDir = active && sort.dir === 'asc' ? 'desc' : 'asc';
              return (
                <th
                  key={c.key}
                  scope="col"
                  data-align={c.align}
                  data-width={c.width}
                  {...(c.sortable
                    ? {
                        'aria-sort': active
                          ? sort.dir === 'asc'
                            ? ('ascending' as const)
                            : ('descending' as const)
                          : ('none' as const),
                      }
                    : {})}
                >
                  {c.sortable && sortHref ? (
                    <a href={sortHref(c.key, next)}>
                      {c.header}
                      <VisuallyHidden>
                        {next === 'asc' ? ', sort ascending' : ', sort descending'}
                      </VisuallyHidden>
                    </a>
                  ) : (
                    c.header
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={rowKey(row)}>
              {columns.map((c) => (
                <td key={c.key} data-align={c.align} data-width={c.width}>
                  {c.cell(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
