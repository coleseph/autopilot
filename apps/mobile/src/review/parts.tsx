/** The read-only parts of the review screen (T-919): requirements, source facts, answers. */
import { useState } from 'react';
import { Pressable, View } from 'react-native';
import type { AnswerView, ReviewView } from '@autopilot/app-client/review';
import {
  Badge,
  Card,
  Checkbox,
  Cluster,
  InlineStatus,
  Section,
  Stack,
  Text,
  minTarget,
} from '../ui';
import type { DecisionNote } from './decision';
import { WriteNote } from '../shell/notes';
import type { WriteState } from '../data';

type Source = { readonly id: string; readonly text: string };

/**
 * The facts behind a line. Web opens them on hover or a disclosure; the phone opens them on a tap
 * (parity note). The control is a button that reports expanded or collapsed, and each fact is its
 * own text, so VoiceOver and TalkBack reach every one (T-919 AC 4).
 */
export function SourceFacts({ sources }: { readonly sources: readonly Source[] }) {
  const [open, setOpen] = useState(false);
  const label = `Source facts (${String(sources.length)})`;
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={open ? 'Hides the facts' : 'Shows the facts this comes from'}
        accessibilityState={{ expanded: open }}
        onPress={() => {
          setOpen((o) => !o);
        }}
        style={{ minHeight: minTarget(), justifyContent: 'center' }}
      >
        <Text color="primary">{label}</Text>
      </Pressable>
      {open ? (
        <Stack gap="2">
          {sources.length === 0 ? <Text color="textMuted">No source facts.</Text> : null}
          {sources.map((s) => (
            <Text key={s.id}>{s.text}</Text>
          ))}
        </Stack>
      ) : null}
    </View>
  );
}

export function Requirements({ view }: { readonly view: ReviewView }) {
  return (
    <Section title="What the posting asks for">
      <Stack gap="2">
        {view.requirements.map((r) => (
          <Cluster key={r.text}>
            <Text>{r.text}</Text>
            <Badge tone={r.covered ? 'neutral' : 'attention'}>
              {r.covered ? 'Covered' : 'Not covered'}
            </Badge>
          </Cluster>
        ))}
      </Stack>
    </Section>
  );
}

function AnswerRow({ answer }: { readonly answer: AnswerView }) {
  return (
    <Card>
      <Text bold>{answer.fieldLabel}</Text>
      <Text>{answer.display}</Text>
      <Badge tone={answer.needsYou ? 'attention' : 'neutral'}>{answer.sourceLabel}</Badge>
    </Card>
  );
}

export function Answers({ view }: { readonly view: ReviewView }) {
  return (
    <Section title="Application answers" description="Every answer and where it came from">
      <Stack gap="2">
        {view.answers.map((a) => (
          <AnswerRow key={a.fieldLabel} answer={a} />
        ))}
        {view.secondAddressNote === null ? null : <Text>{view.secondAddressNote}</Text>}
      </Stack>
    </Section>
  );
}

/** What a decision came to, and the data layer's note for a write that was not sent or not heard. */
export function DecisionStatus({
  state,
  note,
}: {
  readonly state: WriteState;
  readonly note: DecisionNote | null;
}) {
  return (
    <>
      {note === null ? null : <InlineStatus tone={note.tone}>{note.text}</InlineStatus>}
      <WriteNote state={state} />
    </>
  );
}

/** T-998 AC 9: the warning at the employer the person excluded, and the tick that the press needs then. */
export function EmployerConfirm({
  warning,
  label,
  checked,
  onChange,
}: {
  readonly warning: string | null;
  readonly label: string;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
}) {
  if (warning === null) return null;
  return (
    <Stack gap="2">
      <Text accessibilityRole="alert">{warning}</Text>
      <Checkbox label={label} checked={checked} onChange={onChange} />
    </Stack>
  );
}
