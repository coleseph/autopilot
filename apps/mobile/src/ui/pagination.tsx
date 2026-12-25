/**
 * Pagination as load more (T-907 section 2). Pair `onEndReached` of the list with `onLoadMore`; the
 * visible button is always there while more remains, so a screen reader user is never stuck at the
 * end of a list that grows only on scroll.
 */
import { View } from 'react-native';
import { Button } from './button';
import { Text } from './text';
import { space } from './tokens.gen';

export function Pagination({
  hasMore,
  loading = false,
  onLoadMore,
  summary,
}: {
  readonly hasMore: boolean;
  readonly loading?: boolean;
  readonly onLoadMore: () => void;
  readonly summary?: string;
}) {
  return (
    <View style={{ gap: space.space2, alignItems: 'stretch' }}>
      {summary === undefined ? null : (
        <Text color="textMuted" accessibilityLiveRegion="polite">
          {summary}
        </Text>
      )}
      {hasMore ? (
        <Button variant="secondary" pending={loading} onPress={onLoadMore}>
          Load more
        </Button>
      ) : null}
    </View>
  );
}
