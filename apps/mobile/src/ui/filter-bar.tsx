/**
 * FilterBar: chips for the active filters, scrolling sideways, and a "Filters" button that opens a
 * sheet holding the same controls (T-907 section 2).
 */
import { useState, type ReactNode } from 'react';
import { ScrollView, View } from 'react-native';
import { Button } from './button';
import { Sheet } from './sheet';
import { Badge } from './surfaces';
import { space } from './tokens.gen';

export function FilterBar({
  label,
  active,
  onClear,
  children,
}: {
  /** Names the bar and its sheet, for example "Matches". */
  readonly label: string;
  /** One chip per active filter, already worded ("Remote", "Posted this week"). */
  readonly active: readonly string[];
  readonly onClear?: () => void;
  /** The filter controls, shown in the sheet. */
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <View accessibilityRole="search" accessibilityLabel={label} style={{ gap: space.space2 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.space2 }}>
        <Button
          variant="secondary"
          size="sm"
          onPress={() => {
            setOpen(true);
          }}
          accessibilityHint={
            active.length === 0 ? 'No filters on' : `${String(active.length)} filters on`
          }
        >
          Filters
        </Button>
        {active.length > 0 && onClear !== undefined ? (
          <Button variant="ghost" size="sm" onPress={onClear}>
            Clear
          </Button>
        ) : null}
      </View>
      {active.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: space.space2 }}
        >
          {active.map((chip) => (
            <Badge key={chip} tone="info">
              {chip}
            </Badge>
          ))}
        </ScrollView>
      ) : null}
      <Sheet
        visible={open}
        title={`Filter ${label.toLowerCase()}`}
        onClose={() => {
          setOpen(false);
        }}
      >
        {children}
      </Sheet>
    </View>
  );
}
