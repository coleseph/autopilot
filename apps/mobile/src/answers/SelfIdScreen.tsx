/**
 * Self-identification on the phone (T-923, T-206, ADR-0013). The questions are voluntary and S3:
 * nothing is ever pre-selected, "decline" is one of the options the API offers, and a saved choice
 * appears only as dots. To see one, the person taps Show, passes the step-up check, and the labels
 * are read once into this component's state (never the query cache, a route parameter, a log or
 * the disk), shown by `SensitiveValue` (blocked from screenshots, hidden after two minutes or when
 * the app leaves the foreground) and dropped from memory when it hides again.
 */
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import {
  NOTICE_TEXT,
  OPTIONS_CHANGED_TEXT,
  SELF_ID_HIDDEN_NOTE,
  chosenLabels,
  loadSelfId,
  revealSelfId,
  saveSelfId,
  selfIdRow,
  validChoices,
  type SelfIdQuestion,
  type SelfIdRow,
} from '@autopilot/app-client/answers';
import { keyOf, useQuery, useWrite } from '../data';
import { SensitiveValue } from '../security/sensitive-value';
import { useStepUp } from '../session/step-up/prompt';
import { StateView } from '../shell/state-view';
import { Badge, Button, Card, Checkbox, RadioGroup, Stack, Text } from '../ui';
import { SectionFrame, type AnswersSection } from './common';

export const SELF_ID_KEY = keyOf('selfid.status');

type Picks = Readonly<Record<string, readonly string[]>>;
interface Shown {
  readonly intentKey: string;
  readonly text: string;
}

function Choices({
  q,
  picked,
  onPick,
}: {
  readonly q: SelfIdRow;
  readonly picked: readonly string[];
  readonly onPick: (ids: readonly string[]) => void;
}) {
  if (!q.multi) {
    return (
      <RadioGroup
        legend={q.label}
        hint={q.explanation}
        options={q.options.map((o) => ({ value: o.id, label: o.label }))}
        value={picked[0]}
        onChange={(id) => {
          onPick([id]);
        }}
      />
    );
  }
  return (
    <Stack gap="2">
      <Text bold>{q.label}</Text>
      <Text variant="sm" color="textMuted">
        {q.explanation}
      </Text>
      {q.options.map((o) => (
        <Checkbox
          key={o.id}
          label={o.label}
          checked={picked.includes(o.id)}
          onChange={(on) => {
            onPick(on ? [...picked, o.id] : picked.filter((id) => id !== o.id));
          }}
        />
      ))}
    </Stack>
  );
}

interface CardProps {
  readonly source: SelfIdQuestion;
  readonly picked: readonly string[];
  readonly shown: string | null;
  readonly busy: boolean;
  readonly onPick: (ids: readonly string[]) => void;
  readonly onSave: () => void;
  readonly onShow: () => void;
  readonly onHide: () => void;
}

function QuestionCard({ source, picked, shown, busy, onPick, onSave, onShow, onHide }: CardProps) {
  const q = selfIdRow(source);
  const answered = q.state === 'answered';
  return (
    <Card>
      <Stack gap="3">
        <Choices q={q} picked={picked} onPick={onPick} />
        <Text variant="sm" color="textMuted">
          {q.required ? 'Required to apply.' : 'Optional.'}
        </Text>
        <Badge tone={answered ? 'success' : 'neutral'}>{q.shown}</Badge>
        <Button variant="secondary" pending={busy} disabled={picked.length === 0} onPress={onSave}>
          {answered ? `Change my answer for ${q.label}` : `Save my answer for ${q.label}`}
        </Button>
        {answered && shown === null ? (
          <>
            <Text variant="sm" color="textMuted">
              {SELF_ID_HIDDEN_NOTE}
            </Text>
            <Button size="sm" variant="ghost" onPress={onShow}>
              {`Show my saved choice for ${q.label}`}
            </Button>
          </>
        ) : null}
        {shown === null ? null : (
          <SensitiveValue label={q.label} value={shown} level="S3" startRevealed onHide={onHide} />
        )}
      </Stack>
    </Card>
  );
}

function useSelfId() {
  const query = useQuery(SELF_ID_KEY, loadSelfId);
  const stepUp = useStepUp();
  const [picks, setPicks] = useState<Picks>({});
  const [shown, setShown] = useState<Shown | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [last, setLast] = useState<'save' | 'reveal'>('save');
  // Choices not yet saved leave memory when the app leaves the foreground (second review of #733).
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') setPicks({});
    });
    return () => {
      sub.remove();
    };
  }, []);
  const save = useWrite((call, a: { intentKey: string; choices: readonly string[] }) =>
    saveSelfId(call, a.intentKey, a.choices),
  );
  const reveal = useWrite((call, a: { intentKey: string }, ctx) =>
    stepUp.perform(
      {
        label: 'Show a saved self-ID choice',
        run: (grant) => revealSelfId(grant === undefined ? call : ctx.callWith(grant), a.intentKey),
      },
      'self-id',
    ),
  );
  return {
    query,
    picks,
    setPicks,
    shown,
    setShown,
    notice,
    setNotice,
    save,
    reveal,
    last,
    setLast,
  };
}

type SelfId = ReturnType<typeof useSelfId>;

/** The two taps: save a chosen answer, and show a saved one after the step-up check. */
function useSelfIdActions(s: SelfId) {
  const saveOne = async (q: SelfIdQuestion) => {
    const choices = validChoices(q, s.picks[q.intentKey] ?? []);
    if (choices.length === 0) return;
    s.setLast('save');
    const out = await s.save.run({ intentKey: q.intentKey, choices });
    if (out?.ok !== true) return;
    // The choice leaves memory as soon as it is saved; the next time it is chosen on purpose.
    s.setPicks({ ...s.picks, [q.intentKey]: [] });
    s.setShown(null);
    s.setNotice(NOTICE_TEXT.self_id_saved ?? null);
    s.query.refresh();
  };
  const showOne = async (q: SelfIdQuestion) => {
    s.setNotice(null);
    s.setLast('reveal');
    const out = await s.reveal.run({ intentKey: q.intentKey });
    if (out?.ok !== true) return;
    const labels = chosenLabels(q, out.value);
    s.setShown({
      intentKey: q.intentKey,
      text: labels.length === 0 ? OPTIONS_CHANGED_TEXT : labels.join(', '),
    });
  };
  return { saveOne, showOne };
}

function Questions({
  data,
  s,
}: {
  readonly data: { readonly questions: readonly SelfIdQuestion[]; readonly complete: boolean };
  readonly s: SelfId;
}) {
  const { saveOne, showOne } = useSelfIdActions(s);
  if (data.questions.length === 0)
    return (
      <StateView
        kind="empty"
        title="No questions right now"
        description="Nothing is asked of you here."
      />
    );
  return (
    <Stack gap="3">
      <Text accessibilityLiveRegion="polite">
        {data.complete
          ? 'Every required question has your answer.'
          : 'Some required questions still need your answer.'}
      </Text>
      {data.questions.map((q) => (
        <QuestionCard
          key={q.intentKey}
          source={q}
          picked={s.picks[q.intentKey] ?? []}
          shown={s.shown?.intentKey === q.intentKey ? s.shown.text : null}
          busy={s.save.state.status === 'pending'}
          onPick={(ids) => {
            s.setPicks({ ...s.picks, [q.intentKey]: ids });
          }}
          onSave={() => void saveOne(q)}
          onShow={() => void showOne(q)}
          onHide={() => {
            s.setShown(null);
          }}
        />
      ))}
    </Stack>
  );
}

export function SelfIdScreen({
  onSelectSection,
}: {
  readonly onSelectSection: (s: AnswersSection) => void;
}) {
  const s = useSelfId();
  return (
    <SectionFrame
      query={s.query}
      testID="self-id-ready"
      title="Self-ID"
      description="Voluntary questions some employers ask for equal-opportunity reporting. You choose every answer yourself: there is no default, and declining is always an option. A saved answer shows as dots, and showing it needs a quick check that it is you."
      section="self-id"
      onSelectSection={onSelectSection}
      notice={s.notice}
      write={s.last === 'save' ? s.save.state : s.reveal.state}
    >
      {(data) => <Questions data={data} s={s} />}
    </SectionFrame>
  );
}
