/**
 * Practice interviews on the phone (T-928 part 3): the questions to practise, starting a typed
 * session, and the voice status with its consent switch. Typing always works, with or without voice
 * consent or microphone permission (AC 4). Nothing from a question or an answer is written to disk
 * or logged: the data layer keeps it in memory only (T-911 R1).
 */
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import {
  ERROR,
  NOTICE,
  REASON_LABEL,
  createSession,
  loadQueue,
  loadVoiceStatus,
  setVoiceConsent,
} from '@autopilot/app-client/practice';
import type { VoiceStatus } from '@autopilot/contracts';

type QueueItem = {
  readonly questionKey: string;
  readonly questionText: string;
  readonly reason: 'due' | 'new_pack' | 'common';
};
import { keyOf, useQuery, useWrite, type Query } from '../data';
import { OldDataBanner, WriteNote } from '../shell/notes';
import { ScreenHeader } from '../shell/screen-header';
import { StateView, stateKindFor } from '../shell/state-view';
import { Badge, Button, Card, Text, space, useTheme } from '../ui';

export const PRACTICE_INTRO =
  'Pick a question and type your answer. You get feedback on structure, detail and results, with the lines that worked quoted back to you.';

function Voice({
  status,
  onChanged,
}: {
  readonly status: VoiceStatus;
  readonly onChanged: () => void;
}) {
  const write = useWrite<boolean, VoiceStatus>((call, granted) => setVoiceConsent(call, granted));
  const set = (granted: boolean) => {
    void write.run(granted).then((out) => {
      if (out?.ok === true) onChanged();
    });
  };
  if (!status.available)
    return (
      <Text testID="voice-unavailable">
        Voice practice is not switched on yet. Typing works the same way and stays available
        afterwards.
      </Text>
    );
  return (
    <Card>
      <View style={styles.body}>
        <WriteNote state={write.state} />
        <Text bold accessibilityRole="header">
          {status.consented ? 'Voice practice is on' : 'Practice out loud'}
        </Text>
        <Text>
          {status.consented
            ? `You have about ${String(Math.floor(status.secondsLeft / 60))} minutes of spoken practice left this month. Typing is always available. ${NOTICE.voice_off}`
            : 'If you turn this on, you can speak your answer. Your recording is sent to Amazon Transcribe to turn it into text, then deleted within 24 hours; we keep only the text. The microphone is never opened until you press record, and you can type instead at any time.'}
        </Text>
        <Button
          variant="secondary"
          pending={write.state.status === 'pending'}
          onPress={() => {
            set(!status.consented);
          }}
        >
          {status.consented ? 'Switch voice practice off' : 'Allow voice practice'}
        </Button>
      </View>
    </Card>
  );
}

function Questions({
  items,
  disabled,
  onStart,
}: {
  readonly items: readonly QueueItem[];
  readonly disabled: boolean;
  readonly onStart: (questionKey: string) => void;
}) {
  return (
    <>
      {items.map((item) => (
        <Card key={item.questionKey}>
          <View style={styles.body}>
            <Text>{item.questionText}</Text>
            <Badge tone={item.reason === 'due' ? 'warning' : 'neutral'}>
              {REASON_LABEL[item.reason] ?? item.reason}
            </Badge>
            <Button
              variant="secondary"
              disabled={disabled}
              onPress={() => {
                onStart(item.questionKey);
              }}
            >
              Practice this question
            </Button>
          </View>
        </Card>
      ))}
    </>
  );
}

type Items = readonly QueueItem[];

function QueueBody({
  query,
  disabled,
  onStart,
}: {
  readonly query: Query<Items>;
  readonly disabled: boolean;
  readonly onStart: (questionKey: string) => void;
}) {
  const state = query.state;
  if (state.status === 'loading') return <StateView kind="loading" />;
  if (state.status === 'error') {
    const failure = stateKindFor(state.reason, state.offline);
    return failure === null ? (
      <Text accessibilityRole="alert">{ERROR.signed_out}</Text>
    ) : (
      <StateView kind={failure} traceId={state.traceId} onRetry={query.refresh} />
    );
  }
  return (
    <>
      {state.old ? (
        <OldDataBanner fetchedAt={state.fetchedAt} now={Date.now()} onRetry={query.refresh} />
      ) : null}
      {state.data.length === 0 ? (
        <StateView
          kind="empty"
          title="No questions yet"
          description="Questions from your interview prep pack and the common ones show up here."
        />
      ) : (
        <Questions items={state.data} disabled={state.old || disabled} onStart={onStart} />
      )}
    </>
  );
}

export function PracticeScreen({
  onBack,
  onOpenSession,
}: {
  readonly onBack: () => void;
  readonly onOpenSession: (sessionId: string) => void;
}) {
  const { colors } = useTheme();
  const queue = useQuery(keyOf('practice.queue'), loadQueue);
  const voice = useQuery(keyOf('practice.voiceStatus'), loadVoiceStatus);
  const start = useWrite<string, { id: string }>((call, questionKey) =>
    createSession(call, questionKey, 'text'),
  );
  const begin = (questionKey: string) => {
    void start.run(questionKey).then((out) => {
      if (out?.ok === true) onOpenSession(out.value.id);
    });
  };
  const startFailed = start.state.status === 'failed' ? start.state.reason : null;
  return (
    <View style={[styles.root, { backgroundColor: colors.bg }]}>
      <ScreenHeader title="Practice interviews" />
      <Button variant="ghost" testID="practice-back" onPress={onBack}>
        Back to interviews
      </Button>
      <ScrollView
        contentContainerStyle={styles.body}
        refreshControl={
          <RefreshControl
            refreshing={queue.refreshing}
            onRefresh={() => {
              queue.refresh();
              voice.refresh();
            }}
          />
        }
      >
        <Text>{PRACTICE_INTRO}</Text>
        <WriteNote state={start.state} />
        {startFailed === null ? null : <Text accessibilityRole="alert">{ERROR[startFailed]}</Text>}
        {voice.state.status === 'ready' ? (
          <Voice status={voice.state.data} onChanged={voice.refresh} />
        ) : null}
        <QueueBody query={queue} disabled={start.state.status === 'pending'} onStart={begin} />
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, padding: space.space4 },
  body: { gap: space.space3, paddingBottom: space.space6 },
});
