/**
 * Board: a column pager (T-907 section 2). One column per page, snapping, with a segmented header of
 * column names and counts, and the selection haptic when the column changes. A card opens its detail
 * screen; moving it between columns stays a detail action, as on web (no drag). Under reduced motion
 * the pager jumps instead of animating (D8).
 */
import { useRef, useState, type ReactNode } from 'react';
import {
  FlatList,
  Pressable,
  View,
  useWindowDimensions,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { useReducedMotion } from './accessibility';
import { haptic } from './haptics';
import { LinkTabs } from './link-tabs';
import { Text } from './text';
import { Card } from './surfaces';
import { Badge, type BadgeTone } from './surfaces';
import { space } from './tokens.gen';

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
  const { width } = useWindowDimensions();
  const reduced = useReducedMotion();
  const list = useRef<FlatList<BoardColumn>>(null);
  const [index, setIndex] = useState(0);
  const page = Math.max(1, width - space.space3 * 2);
  const select = (next: number) => {
    if (next === index || next < 0 || next >= columns.length) return;
    setIndex(next);
    void haptic('selection');
    list.current?.scrollToIndex({ index: next, animated: !reduced });
  };
  const onEnd = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const next = Math.round(e.nativeEvent.contentOffset.x / page);
    if (next !== index && next >= 0 && next < columns.length) {
      setIndex(next);
      void haptic('selection');
    }
  };
  const current = columns[index];
  return (
    <View accessibilityLabel={label} style={{ gap: space.space3 }}>
      <LinkTabs
        label={`${label} columns`}
        tabs={columns.map((c) => ({ id: c.id, label: c.title, count: c.count }))}
        value={current?.id ?? ''}
        onSelect={(id) => {
          select(columns.findIndex((c) => c.id === id));
        }}
      />
      <FlatList
        ref={list}
        data={columns}
        horizontal
        pagingEnabled
        snapToInterval={page}
        decelerationRate="fast"
        showsHorizontalScrollIndicator={false}
        keyExtractor={(c) => c.id}
        getItemLayout={(_d, i) => ({ length: page, offset: page * i, index: i })}
        onMomentumScrollEnd={onEnd}
        renderItem={({ item }) => (
          <View
            style={{ width: page, gap: space.space2 }}
            accessibilityLabel={`${item.title}, ${String(item.count)}`}
          >
            {item.count === 0 ? <Text color="textMuted">Nothing here</Text> : item.children}
          </View>
        )}
      />
    </View>
  );
}

/** A card on the board; the whole card opens its detail screen. */
export function BoardCard({
  title,
  subtitle,
  badge,
  onPress,
}: {
  readonly title: string;
  readonly subtitle?: string;
  readonly badge?: { readonly text: string; readonly tone?: BadgeTone };
  readonly onPress: () => void;
}) {
  const name = [title, subtitle, badge?.text].filter(Boolean).join(', ');
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={name}
      accessibilityState={{}}
      onPress={onPress}
    >
      <Card>
        <Text bold>{title}</Text>
        {subtitle === undefined ? null : <Text color="textMuted">{subtitle}</Text>}
        {badge === undefined ? null : <Badge tone={badge.tone ?? 'neutral'}>{badge.text}</Badge>}
      </Card>
    </Pressable>
  );
}
