/**
 * DataTable as a card list (T-907 section 2). Each row is a card: the column marked `primary` (the
 * first, by default) is its title and the others are label and value pairs, so every value stays
 * readable at 200% text. Sorting is a sheet. A wide table does not fit a phone.
 */
import { useState, type ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import { Button } from './button';
import { Sheet } from './sheet';
import { Card } from './surfaces';
import { Text } from './text';
import { space } from './tokens.gen';

export type SortDir = 'asc' | 'desc';

export interface Column<Row> {
  readonly key: string;
  readonly header: string;
  readonly cell: (row: Row) => ReactNode;
  readonly sortable?: boolean;
  /** The card title. Defaults to the first column. */
  readonly primary?: boolean;
}

function RowCard<Row>({
  row,
  primary,
  rest,
  onPress,
}: {
  readonly row: Row;
  readonly primary: Column<Row> | undefined;
  readonly rest: readonly Column<Row>[];
  readonly onPress: ((row: Row) => void) | undefined;
}) {
  const body = (
    <Card>
      {primary === undefined ? null : <Text bold>{primary.cell(row)}</Text>}
      {rest.map((c) => (
        <View key={c.key} style={{ flexDirection: 'row', gap: space.space2 }}>
          <Text color="textMuted">{c.header}</Text>
          <Text style={{ flexShrink: 1 }}>{c.cell(row)}</Text>
        </View>
      ))}
    </Card>
  );
  if (onPress === undefined) return <View>{body}</View>;
  const name = [primary, ...rest]
    .map((c) => (c === undefined ? '' : `${c.header} ${nodeText(c.cell(row))}`))
    .join(', ');
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{}}
      accessibilityLabel={name}
      onPress={() => {
        onPress(row);
      }}
    >
      {body}
    </Pressable>
  );
}

function SortSheet({
  visible,
  columns,
  sort,
  onPick,
  onClose,
}: {
  readonly visible: boolean;
  readonly columns: readonly Column<never>[];
  readonly sort: { readonly key: string; readonly dir: SortDir } | undefined;
  readonly onPick: (key: string, dir: SortDir) => void;
  readonly onClose: () => void;
}) {
  return (
    <Sheet visible={visible} title="Sort by" onClose={onClose}>
      {columns.flatMap((c) =>
        (['asc', 'desc'] as const).map((dir) => (
          <Button
            key={`${c.key}-${dir}`}
            variant={sort?.key === c.key && sort.dir === dir ? 'primary' : 'secondary'}
            onPress={() => {
              onPick(c.key, dir);
            }}
          >
            {`${c.header}, ${dir === 'asc' ? 'ascending' : 'descending'}`}
          </Button>
        )),
      )}
    </Sheet>
  );
}

export function DataTable<Row>({
  caption,
  columns,
  rows,
  rowKey,
  sort,
  onSort,
  onRowPress,
  empty,
}: {
  readonly caption: string;
  readonly columns: readonly Column<Row>[];
  readonly rows: readonly Row[];
  readonly rowKey: (row: Row) => string;
  readonly sort?: { readonly key: string; readonly dir: SortDir };
  readonly onSort?: (key: string, dir: SortDir) => void;
  readonly onRowPress?: (row: Row) => void;
  readonly empty: ReactNode;
}) {
  const [sorting, setSorting] = useState(false);
  const primary = columns.find((c) => c.primary === true) ?? columns[0];
  const rest = columns.filter((c) => c !== primary);
  const sortable = columns.filter((c) => c.sortable === true);
  if (rows.length === 0) return <>{empty}</>;
  const sortLabel =
    sort === undefined
      ? 'Sort'
      : `Sort: ${columns.find((c) => c.key === sort.key)?.header ?? ''}, ${sort.dir === 'asc' ? 'ascending' : 'descending'}`;
  return (
    <View accessibilityLabel={caption} style={{ gap: space.space2 }}>
      {onSort !== undefined && sortable.length > 0 ? (
        <Button
          variant="secondary"
          size="sm"
          onPress={() => {
            setSorting(true);
          }}
        >
          {sortLabel}
        </Button>
      ) : null}
      {rows.map((row) => (
        <RowCard key={rowKey(row)} row={row} primary={primary} rest={rest} onPress={onRowPress} />
      ))}
      <SortSheet
        visible={sorting}
        columns={sortable}
        sort={sort}
        onPick={(key, dir) => {
          onSort?.(key, dir);
          setSorting(false);
        }}
        onClose={() => {
          setSorting(false);
        }}
      />
    </View>
  );
}

/** The plain text of a cell, for the row's accessible name. */
function nodeText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  return '';
}
