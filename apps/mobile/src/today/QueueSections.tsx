/**
 * The three queues under Needs you (T-511 on web, T-916 here): counts first, then each list. The
 * rules (which application lands where, the cap, the notes) come from `@autopilot/app-client/today`.
 */
import { Pressable, View } from 'react-native';
import {
  TODAY_COPY,
  buildToday,
  moreLine,
  type TodaySection,
  type TodayView,
} from '@autopilot/app-client/today';
import {
  Card,
  EmptyState,
  Section,
  StatGroup,
  StatTile,
  Stack,
  Text,
  hitSlopFor,
  minTarget,
} from '../ui';

const count = (s: TodaySection): string => String(s.entries.length + s.more);

function QueueList({
  heading,
  section,
  action,
  emptyTitle,
  emptyDescription,
  onOpen,
  onSeeAll,
}: {
  readonly heading: string;
  readonly section: TodaySection;
  readonly action: string;
  readonly emptyTitle: string;
  readonly emptyDescription: string;
  readonly onOpen: (href: string) => void;
  readonly onSeeAll: () => void;
}) {
  return (
    <Section title={heading}>
      {section.entries.length === 0 ? (
        <EmptyState title={emptyTitle} description={emptyDescription} />
      ) : (
        <Stack>
          {section.entries.map((e) => (
            <Card key={e.id}>
              <Pressable
                accessibilityRole="link"
                accessibilityLabel={`${action}: ${e.title}, ${e.company}`}
                onPress={() => {
                  // The phone has no review screen until T-919; a row opens the application's own page (T-918).
                  onOpen(`/applications/${e.id}`);
                }}
                hitSlop={hitSlopFor(minTarget(), 20)}
                style={{ minHeight: minTarget(), justifyContent: 'center' }}
              >
                <Text bold>{e.title}</Text>
                <Text color="textMuted">{e.company}</Text>
              </Pressable>
              <Text>{e.note}</Text>
            </Card>
          ))}
        </Stack>
      )}
      {section.more > 0 ? (
        <View>
          <Text>{moreLine(section.more)}</Text>
          <Pressable
            accessibilityRole="link"
            onPress={onSeeAll}
            hitSlop={hitSlopFor(minTarget(), 20)}
            style={{ minHeight: minTarget(), justifyContent: 'center' }}
          >
            <Text color="primary">{TODAY_COPY.seeAll}</Text>
          </Pressable>
        </View>
      ) : null}
    </Section>
  );
}

export function QueueSections({
  view,
  onOpen,
  onSeeAll,
}: {
  readonly view: TodayView;
  readonly onOpen: (href: string) => void;
  readonly onSeeAll: () => void;
}) {
  const c = TODAY_COPY;
  return (
    <>
      <StatGroup>
        <StatTile label={c.oneTap.heading} value={count(view.oneTap)} />
        <StatTile label={c.interviews.heading} value={count(view.interviews)} />
        <StatTile label={c.followUps.heading} value={count(view.followUps)} />
      </StatGroup>
      <QueueList section={view.oneTap} {...c.oneTap} onOpen={onOpen} onSeeAll={onSeeAll} />
      <QueueList section={view.interviews} {...c.interviews} onOpen={onOpen} onSeeAll={onSeeAll} />
      <QueueList section={view.followUps} {...c.followUps} onOpen={onOpen} onSeeAll={onSeeAll} />
    </>
  );
}

export { buildToday };
