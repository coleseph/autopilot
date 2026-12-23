import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  Board,
  BoardCard,
  DataTable,
  LinkTabs,
  Pagination,
  SkeletonTable,
  StatTile,
  Tabs,
} from './index.js';

const html = (n: React.ReactElement) => renderToStaticMarkup(n);

describe('data views (T-719 part 4)', () => {
  it('LinkTabs mark the current page and show counts', () => {
    const out = html(
      <LinkTabs
        label="Views"
        items={[
          { href: '/a', label: 'A', current: true, count: 2 },
          { href: '/b', label: 'B' },
        ]}
      />,
    );
    expect(out).toContain('aria-current="page"');
    expect(out).toContain('>2<');
    expect(out.match(/aria-current/g)).toHaveLength(1);
  });

  it('Tabs render every panel, only the selected one visible, wired by ids', () => {
    const out = html(
      <Tabs
        label="T"
        tabs={[
          { id: 'a', label: 'A', panel: 'pa' },
          { id: 'b', label: 'B', panel: 'pb' },
        ]}
      />,
    );
    expect(out.match(/role="tab"/g)).toHaveLength(2);
    expect(out.match(/hidden=""/g)).toHaveLength(1);
    expect(out).toContain('aria-selected="true"');
    expect(out).toContain('tabindex="-1"');
  });

  it('DataTable has caption, scoped headers, aria-sort and sort links; empty renders the slot', () => {
    const cols = [{ key: 'n', header: 'Name', cell: (r: { n: string }) => r.n, sortable: true }];
    const out = html(
      <DataTable
        id="t"
        caption="People"
        columns={cols}
        rows={[{ n: 'x' }]}
        rowKey={(r) => r.n}
        sort={{ key: 'n', dir: 'asc' }}
        sortHref={(k, d) => `?s=${k}&d=${d}`}
        empty={<p>none</p>}
      />,
    );
    expect(out).toContain('<caption id="t-caption"');
    expect(out).toContain('scope="col"');
    expect(out).toContain('aria-sort="ascending"');
    expect(out).toContain('?s=n&amp;d=desc');
    expect(out).toContain('sort descending');
    const empty = html(
      <DataTable
        id="t"
        caption="People"
        columns={cols}
        rows={[]}
        rowKey={() => ''}
        empty={<p>none</p>}
      />,
    );
    expect(empty).toBe('<p>none</p>');
  });

  it('Board opens non-empty columns only and cards link only by title', () => {
    const out = html(
      <Board
        label="B"
        columns={[
          { id: 'a', title: 'A', count: 1, children: <BoardCard href="/x" title="X" /> },
          { id: 'b', title: 'B', count: 0, children: null },
        ]}
      />,
    );
    expect(out.match(/<details[^>]*open/g)).toHaveLength(1);
    expect(out.match(/<a /g)).toHaveLength(1);
  });

  it('Pagination disables a missing side without a link; StatTile links only the label', () => {
    const p = html(<Pagination nextHref="/n" />);
    expect(p).toContain('aria-disabled="true"');
    expect(p.match(/<a /g)).toHaveLength(1);
    const s = html(
      <StatTile label="Replies" value="7" href="/r" delta={{ text: 'n=7', tone: 'success' }} />,
    );
    expect(s).toContain('<dt><a class="ap-link-target" href="/r">Replies</a></dt>');
    expect(s).toContain('data-tone="success"');
  });

  it('skeletons are hidden from assistive tech', () => {
    expect(html(<SkeletonTable rows={1} columns={2} />)).toContain('aria-hidden="true"');
  });
});
