/**
 * One practice session on the phone (T-928 part 3): the question, a typed answer, the STAR feedback
 * and deleting the session. Typing always works (AC 4): the answer goes to `practice.answer` as text
 * whatever the voice consent or the microphone says. The answer and the feedback stay in memory only.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import {
  DIMENSION_LABEL,
  ERROR,
  FAILURE,
  NOTICE,
  PRACTICE_TEXT_MAX,
  PRACTICE_TEXT_MIN_WORDS,
  deleteSession,
  loadSession,
  loadVoiceStatus,
  submitText,
  wordCount,
} from '@autopilot/app-client/practice';
import type { Call } from '@autopilot/app-client';
import type { PracticeSessionView } from '@autopilot/contracts';
import { keyOf, useData, useQuery, useWrite } from '../data';
import { observeCall } from '../data/observed-call';
import { WriteNote } from '../shell/notes';
import { ScreenHeader } from '../shell/screen-header';
import { StateView, stateKindFor } from '../shell/state-view';
import { Button, Card, Field, Text, Textarea, space, useTheme } from '../ui';
import { VoicePanel } from './voice-panel';
import type { VoiceController } from './voice-controller';

function TypedAnswer({
  session,
  onDone,
}: {
  readonly session: PracticeSessionView;
  readonly onDone: () => void;
}) {
  const [text, setText] = useState('');
  const [short, setShort] = useState(false);
  const write = useWrite<string, PracticeSessionView>((call, answer) =>
    submitText(call, session.id, answer),
  );
  const failed = write.state.status === 'failed' ? write.state.reason : null;
  return (
    <View style={styles.body}>
      <WriteNote state={write.state} />
      {failed === null ? null : <Text accessibilityRole="alert">{ERROR[failed]}</Text>}
      {short ? <Text accessibilityRole="alert">{ERROR.short}</Text> : null}
      <Field label="Your answer" hint={`At least ${String(PRACTICE_TEXT_MIN_WORDS)} words.`}>
        <Textarea
          value={text}
          onChangeText={(t) => {
            setText(t.slice(0, PRACTICE_TEXT_MAX));
            setShort(false);
          }}
          autoCorrect
          testID="practice-answer"
        />
      </Field>
      <Button
        pending={write.state.status === 'pending'}
        onPress={() => {
          if (wordCount(text) < PRACTICE_TEXT_MIN_WORDS) {
            setShort(true);
            return;
          }
          void write.run(text).then((out) => {
            if (out?.ok === true) onDone();
          });
        }}
      >
        Get feedback
      </Button>
    </View>
  );
}

function ScoreCard({ session }: { readonly session: PracticeSessionView }) {
  const score = session.score;
  if (score === null) return null;
  const dims = Object.entries(score.dimensions).filter((e): e is [string, number] => e[1] !== null);
  return (
    <Card>
      <View style={styles.body} testID="practice-score">
        <Text variant="lg" bold accessibilityRole="header">
          {`Score: ${String(score.overall)} out of 100`}
        </Text>
        {dims.map(([k, v]) => (
          <Text key={k}>{`${DIMENSION_LABEL[k] ?? k}: ${String(v)}`}</Text>
        ))}
        {score.worked.length === 0 ? null : (
          <>
            <Text bold accessibilityRole="header">
              What worked
            </Text>
            {score.worked.map((w) => (
              <Text key={w.quote}>{`“${w.quote}”`}</Text>
            ))}
          </>
        )}
        {score.tips.length === 0 ? null : (
          <>
            <Text bold accessibilityRole="header">
              To improve
            </Text>
            {score.tips.map((t) => (
              <Text key={t.text}>{t.text}</Text>
            ))}
          </>
        )}
      </View>
    </Card>
  );
}

/** What builds the controller for a session; tests pass a fake, the app passes the real one. */
export type MakeVoice = (
  call: Call,
  sessionId: string,
  gate: () => { available: boolean; consented: boolean },
) => VoiceController;

/** The spoken answer, offered above the typed one when the server allows it (T-928 part 3b). */
function Voice({
  session,
  refresh,
  makeVoice,
}: {
  readonly session: PracticeSessionView;
  readonly refresh: () => void;
  readonly makeVoice: MakeVoice;
}) {
  const { transport } = useData();
  const status = useQuery(keyOf('practice.voiceStatus'), loadVoiceStatus);
  const gate = useRef({ available: false, consented: false });
  if (status.state.status === 'ready')
    gate.current = {
      available: status.state.data.available,
      consented: status.state.data.consented,
    };
  const controller = useMemo(
    () => makeVoice(observeCall(transport).call, session.id, () => gate.current),
    [makeVoice, transport, session.id],
  );
  useEffect(
    () => () => {
      void controller.unmount();
    },
    [controller],
  );
  return (
    <VoicePanel
      controller={controller}
      canVoice={gate.current.available && gate.current.consented}
      onSent={refresh}
    />
  );
}

function Body({
  session,
  refresh,
  onDeleted,
  makeVoice,
}: {
  readonly session: PracticeSessionView;
  readonly refresh: () => void;
  readonly onDeleted: () => void;
  readonly makeVoice: MakeVoice | undefined;
}) {
  const del = useWrite<null, true>((call) => deleteSession(call, session.id));
  return (
    <View style={styles.body}>
      <Text bold accessibilityRole="header">
        {session.questionText}
      </Text>
      {session.status === 'awaiting_answer' && makeVoice !== undefined ? (
        <Voice session={session} refresh={refresh} makeVoice={makeVoice} />
      ) : null}
      {session.status === 'awaiting_answer' ? (
        <TypedAnswer session={session} onDone={refresh} />
      ) : null}
      {session.status === 'transcribing' || session.status === 'scoring' ? (
        <>
          <Text accessibilityLiveRegion="polite">Scoring your answer…</Text>
          <Button variant="secondary" onPress={refresh}>
            Check again
          </Button>
        </>
      ) : null}
      {session.status === 'failed' ? (
        <Text accessibilityRole="alert">
          {session.failure === null
            ? ERROR.unavailable
            : (FAILURE[session.failure] ?? ERROR.unavailable)}
        </Text>
      ) : null}
      <ScoreCard session={session} />
      <WriteNote state={del.state} />
      <Button
        variant="secondary"
        pending={del.state.status === 'pending'}
        onPress={() => {
          void del.run(null).then((out) => {
            if (out?.ok === true) onDeleted();
          });
        }}
      >
        Delete this session
      </Button>
    </View>
  );
}

export const SESSION_DELETED_TEXT = NOTICE.deleted;

export function PracticeSessionScreen({
  sessionId,
  onBack,
  makeVoice,
}: {
  readonly sessionId: string;
  readonly onBack: () => void;
  readonly makeVoice?: MakeVoice;
}) {
  const { colors } = useTheme();
  const query = useQuery(keyOf('practice.get', { sessionId }), (call) =>
    loadSession(call, sessionId),
  );
  const state = query.state;
  const failure = state.status === 'error' ? stateKindFor(state.reason, state.offline) : null;
  return (
    <View style={[styles.root, { backgroundColor: colors.bg }]}>
      <ScreenHeader title="Practice" />
      <Button variant="ghost" testID="practice-session-back" onPress={onBack}>
        Back to practice
      </Button>
      <ScrollView
        contentContainerStyle={styles.body}
        refreshControl={<RefreshControl refreshing={query.refreshing} onRefresh={query.refresh} />}
      >
        {state.status === 'loading' ? <StateView kind="loading" /> : null}
        {state.status === 'error' ? (
          failure === null ? (
            <Text accessibilityRole="alert">{ERROR.signed_out}</Text>
          ) : (
            <StateView kind={failure} traceId={state.traceId} onRetry={query.refresh} />
          )
        ) : null}
        {state.status === 'ready' ? (
          <Body
            session={state.data}
            refresh={query.refresh}
            onDeleted={onBack}
            makeVoice={makeVoice}
          />
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, padding: space.space4 },
  body: { gap: space.space3, paddingBottom: space.space6 },
});
