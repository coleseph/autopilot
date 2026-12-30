import { Linking, View } from 'react-native';
import type { InterviewItem } from '@autopilot/contracts';
import type { QueueBucket } from '@autopilot/core';
import { factsOf, reminderText } from '@autopilot/app-client/interviews';
import { reminderFor } from '@autopilot/core';
import { Badge, Button, Card, Stack, Text } from '../ui';
import { ScheduleForm } from './schedule-form';
import { formatInterviewTime } from './time';
import type { QueueAction } from './use-queue-actions';

export interface ItemControls {
  /** True while a write runs, or while the app is offline and nothing can be saved. */
  readonly disabled: boolean;
  readonly pending: boolean;
  readonly run: (action: QueueAction) => void;
  /** Opens the prep pack; absent where the screen has no router (tests). */
  readonly openPrep?: (itemId: string) => void;
}

/** The sentence about the scheduling link, in web's words. */
function linkNote(i: InterviewItem): string | null {
  if (i.schedulingUrl !== null || i.scheduledAt !== null) return null;
  return i.senderVerified
    ? 'No scheduling link found. Open the email and reply with your availability.'
    : 'We could not verify the sender, so no link is shown. Open the email and check it before you reply.';
}

function Facts({ item, now }: { readonly item: InterviewItem; readonly now: Date }) {
  const facts = factsOf(item, now);
  const reminder = reminderFor(facts, now);
  const note = linkNote(item);
  return (
    <>
      <Text variant="lg" bold>
        Interview request
      </Text>
      {item.applicationId === null ? (
        <Text color="textMuted">Link to an application to get a prep pack.</Text>
      ) : null}
      {reminder === null ? null : <Badge tone="attention">{reminderText(reminder)}</Badge>}
      {item.scheduledAt === null ? null : (
        <Text>Scheduled for {formatInterviewTime(item.scheduledAt)}</Text>
      )}
      {facts.replyBy === null || item.scheduledAt !== null ? null : (
        <Text>Reply by {facts.replyBy}.</Text>
      )}
      {note === null ? null : <Text color="textMuted">{note}</Text>}
    </>
  );
}

function PrepLink({
  item,
  openPrep,
}: {
  readonly item: InterviewItem;
  readonly openPrep: ItemControls['openPrep'];
}) {
  if (openPrep === undefined || item.applicationId === null) return null;
  return (
    <Button
      variant="secondary"
      testID={`interview-prep-${item.id}`}
      onPress={() => {
        openPrep(item.id);
      }}
    >
      Open prep pack
    </Button>
  );
}

function EndButtons({
  item,
  bucket,
  controls,
}: {
  readonly item: InterviewItem;
  readonly bucket: QueueBucket;
  readonly controls: ItemControls;
}) {
  const { disabled, pending, run } = controls;
  return (
    <View style={{ gap: 8 }}>
      {bucket === 'follow_up' ? (
        <Button
          variant="secondary"
          testID={`interview-thanks-${item.id}`}
          pending={pending}
          disabled={disabled}
          onPress={() => {
            run({ kind: 'thank_you', id: item.id });
          }}
        >
          I sent my thank-you note
        </Button>
      ) : null}
      <Button
        variant="ghost"
        testID={`interview-dismiss-${item.id}`}
        pending={pending}
        disabled={disabled}
        onPress={() => {
          run({ kind: 'dismiss', id: item.id });
        }}
      >
        Remove from queue
      </Button>
    </View>
  );
}

export function QueueItem({
  item,
  bucket,
  now,
  controls,
}: {
  readonly item: InterviewItem;
  readonly bucket: QueueBucket;
  readonly now: Date;
  readonly controls: ItemControls;
}) {
  const { disabled, pending, run, openPrep } = controls;
  const url = item.schedulingUrl;
  return (
    <Card testID={`interview-${item.id}`}>
      <Stack gap="2">
        <Facts item={item} now={now} />
        <PrepLink item={item} openPrep={openPrep} />
        {url === null ? null : (
          <Button
            variant="secondary"
            testID={`interview-link-${item.id}`}
            onPress={() => void Linking.openURL(url)}
          >
            {`Pick a time with ${item.provider ?? 'the scheduler'}`}
          </Button>
        )}
        {bucket === 'ready_to_schedule' ? (
          <ScheduleForm
            itemId={item.id}
            disabled={disabled}
            pending={pending}
            onSave={(at) => {
              run({ kind: 'schedule', id: item.id, at });
            }}
          />
        ) : null}
        <EndButtons item={item} bucket={bucket} controls={controls} />
      </Stack>
    </Card>
  );
}
