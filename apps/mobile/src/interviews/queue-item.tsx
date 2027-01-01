import { Linking, View } from 'react-native';
import type { InterviewItem } from '@autopilot/contracts';
import type { QueueBucket } from '@autopilot/core';
import {
  FORMAT_LABEL,
  factsOf,
  reminderText,
  stageFactsOf,
} from '@autopilot/app-client/interviews';
import { nextStepOf, reminderFor, stageOf } from '@autopilot/core';
import { Badge, Button, Card, Stack, Text } from '../ui';
import { ScheduleForm } from './schedule-form';
import { formatInterviewTime } from './time';
import type { QueueAction } from './use-queue-actions';
import { KindBlock } from './kind-block';
import { WhichApplication } from './which-application';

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
        {`${item.applicationId === null ? 'Interview request' : 'Interview'}: ${nextStepOf(stageOf(stageFactsOf(item, now))).label}`}
      </Text>
      {item.cancelledAt == null ? null : <Badge tone="attention">Cancelled by the employer</Badge>}
      {reminder === null ? null : <Badge tone="attention">{reminderText(reminder)}</Badge>}
      {item.scheduledAt === null ? null : (
        <Text>Scheduled for {formatInterviewTime(item.scheduledAt)}</Text>
      )}
      {facts.replyBy === null || item.scheduledAt !== null ? null : (
        <Text>Reply by {facts.replyBy}.</Text>
      )}
      {note === null ? null : <Text color="textMuted">{note}</Text>}
      <InvitationFacts item={item} />
    </>
  );
}

/** Kind, place and people from the invitation's calendar part (T-847), when one came. */
function InvitationFacts({ item }: { readonly item: InterviewItem }) {
  const inv = item.invitation ?? null;
  if (inv === null) return null;
  const place = inv.location !== null && !inv.location.startsWith('http') ? inv.location : null;
  const url = inv.meetingUrl;
  return (
    <>
      {inv.format === null ? null : <Text>{FORMAT_LABEL[inv.format]}</Text>}
      {place === null ? null : <Text>{`Place: ${place}`}</Text>}
      {inv.interviewers.length === 0 ? null : (
        <Text>{`Interviewers: ${inv.interviewers.join(', ')}`}</Text>
      )}
      {url === null || item.cancelledAt != null ? null : (
        <Button
          variant="secondary"
          testID={`interview-join-${item.id}`}
          onPress={() => void Linking.openURL(url)}
        >
          Join the call
        </Button>
      )}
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

/** The kind of interview and, for an unlinked one, which application it is (T-845, T-847). */
function Guidance({
  item,
  now,
  controls,
}: {
  readonly item: InterviewItem;
  readonly now: Date;
  readonly controls: ItemControls;
}) {
  const { disabled, pending, run } = controls;
  return (
    <>
      {item.cancelledAt == null ? (
        <KindBlock
          item={item}
          now={now}
          disabled={disabled}
          pending={pending}
          onChoose={(interviewKind) => {
            run({ kind: 'interview_kind', id: item.id, interviewKind });
          }}
        />
      ) : null}
      {item.applicationId === null && item.cancelledAt == null ? (
        <WhichApplication
          itemId={item.id}
          disabled={disabled}
          pending={pending}
          onLink={(applicationId) => {
            run({ kind: 'link', id: item.id, applicationId });
          }}
        />
      ) : null}
    </>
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
        <Guidance item={item} now={now} controls={controls} />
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
