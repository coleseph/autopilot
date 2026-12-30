/** This week's insight card on Today (T-511 on web). The sentence comes from app-client's `topCard`. */
import { Pressable } from 'react-native';
import { topCard, type InsightsResponse } from '@autopilot/app-client/insights';
import { TODAY_COPY } from '@autopilot/app-client/today';
import { Card, EmptyState, Section, Text, hitSlopFor, minTarget } from '../ui';

export function InsightSlot({
  data,
  onOpen,
}: {
  readonly data: InsightsResponse;
  readonly onOpen: () => void;
}) {
  const card = topCard(data);
  const c = TODAY_COPY.insight;
  return (
    <Section title={c.heading}>
      {card === null ? (
        <EmptyState title={c.emptyTitle} description={c.emptyDescription} />
      ) : card.status === 'too_small' ? (
        <Card>
          <Text>
            {`Not enough applications to say anything reliable yet: ${String(card.sampleSize)} of the ${String(card.needed)} we need. We will not guess from less.`}
          </Text>
        </Card>
      ) : (
        <Card>
          <Text variant="lg" bold>
            {card.headline}
          </Text>
          <Text>{card.detail}</Text>
          <Pressable
            accessibilityRole="link"
            onPress={onOpen}
            hitSlop={hitSlopFor(minTarget(), 20)}
            style={{ minHeight: minTarget(), justifyContent: 'center' }}
          >
            <Text color="primary">{c.detailsAction}</Text>
          </Pressable>
        </Card>
      )}
    </Section>
  );
}
