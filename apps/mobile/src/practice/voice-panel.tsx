/**
 * The spoken answer on the practice session screen (T-928 part 3b, design sections 1, 3 and 4). It
 * renders the state of the voice controller and nothing else: the controller owns the microphone,
 * the file, the timers and every interruption case. A recording always shows a bar with the elapsed
 * time (AC 1), and the typed answer stays on the screen whatever happens here (AC 4).
 */
import { useEffect, useState } from 'react';
import { Linking, StyleSheet, View } from 'react-native';
import { PRACTICE_VOICE_MAX_MS } from '@autopilot/contracts';
import { messageText, type State } from '@autopilot/app-client/practice';
import { Button, Text, space, useTheme } from '../ui';
import type { VoiceController } from './voice-controller';

export const mmss = (ms: number): string => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60))}:${String(s % 60).padStart(2, '0')}`;
};

function useControllerState(c: VoiceController): State {
  const [state, setState] = useState<State>(c.state());
  useEffect(() => {
    setState(c.state());
    return c.subscribe(setState);
  }, [c]);
  return state;
}

function Notice({ state }: { readonly state: State }) {
  const notice = 'notice' in state ? state.notice : null;
  if (notice === null) return null;
  return (
    <Text accessibilityRole="alert" testID="voice-notice">
      {messageText(notice)}
    </Text>
  );
}

function RecordingBar({ state }: { readonly state: Extract<State, { phase: 'recording' }> }) {
  const { colors } = useTheme();
  const left = PRACTICE_VOICE_MAX_MS - state.elapsedMs;
  return (
    <View
      style={[styles.bar, { backgroundColor: colors.danger }]}
      accessibilityRole="timer"
      accessibilityLabel={`Recording. ${mmss(state.elapsedMs)} recorded, ${mmss(left)} left.`}
      testID="voice-recording-bar"
    >
      <Text bold>{`Recording ${mmss(state.elapsedMs)}`}</Text>
      <Text>{`${mmss(left)} left`}</Text>
    </View>
  );
}

const WAITING: Partial<Record<State['phase'], string>> = {
  asking_permission: 'Waiting for your answer about the microphone…',
  finalizing: 'Saving your answer…',
  uploading: 'Sending your answer…',
};

function Idle({
  state,
  controller,
}: {
  readonly state: Extract<State, { phase: 'idle' }>;
  readonly controller: VoiceController;
}) {
  return (
    <>
      {state.voice ? (
        <Button
          variant="secondary"
          onPress={() => {
            void controller.record();
          }}
        >
          Answer out loud
        </Button>
      ) : null}
      {state.notice?.key === 'mic_off' ? (
        <Button
          variant="ghost"
          onPress={() => {
            void Linking.openSettings();
          }}
        >
          Open settings
        </Button>
      ) : null}
    </>
  );
}

function Review({
  state,
  controller,
}: {
  readonly state: Extract<State, { phase: 'review' }>;
  readonly controller: VoiceController;
}) {
  return (
    <>
      <Text>{`You recorded ${mmss(state.durationMs)}.`}</Text>
      <Button
        onPress={() => {
          controller.send();
        }}
      >
        Send this answer
      </Button>
      <Button
        variant="secondary"
        onPress={() => {
          controller.discard();
          void controller.record();
        }}
      >
        Record again
      </Button>
    </>
  );
}

/** `canVoice` is the server's say (available and consented); the microphone is checked on Record. */
export function VoicePanel({
  controller,
  canVoice,
  onSent,
}: {
  readonly controller: VoiceController;
  readonly canVoice: boolean;
  readonly onSent: () => void;
}) {
  const state = useControllerState(controller);
  useEffect(() => {
    if (state.phase === 'sent') onSent();
  }, [state.phase, onSent]);
  if (!canVoice) return null;
  return (
    <View style={styles.body} testID="voice-panel">
      <Notice state={state} />
      {state.phase === 'idle' ? <Idle state={state} controller={controller} /> : null}
      {WAITING[state.phase] === undefined ? null : (
        <Text accessibilityLiveRegion="polite">{WAITING[state.phase]}</Text>
      )}
      {state.phase === 'recording' ? (
        <>
          <RecordingBar state={state} />
          <Button
            onPress={() => {
              controller.stop();
            }}
          >
            Stop
          </Button>
        </>
      ) : null}
      {state.phase === 'review' ? <Review state={state} controller={controller} /> : null}
      {state.phase === 'upload_failed' ? (
        <>
          <Button
            onPress={() => {
              controller.send();
            }}
          >
            Retry
          </Button>
          <Button
            variant="secondary"
            onPress={() => {
              controller.discard();
            }}
          >
            Discard this recording
          </Button>
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  body: { gap: space.space3 },
  bar: {
    padding: space.space3,
    borderRadius: space.space2,
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
});
