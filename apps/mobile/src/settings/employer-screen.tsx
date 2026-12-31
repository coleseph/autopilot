/**
 * Settings > Current employer on the phone (T-998): who the person works for now, and for each name
 * whether we may apply there. Asked once before automatic sending. Allowing an employer the person
 * excluded is the one step that needs the step-up check. Same routes and words as the website; the
 * names are the person's own typing and are never put in a route, a log or a metric.
 */
import { useState } from 'react';
import {
  ANSWER_LABEL,
  matchedText,
  EMPLOYER_FAILURE_TEXT,
  EMPLOYER_HELP,
  EMPLOYER_QUESTION,
  NOT_ASKED_TEXT,
  NO_EMPLOYER_LABEL,
  NO_EMPLOYER_TEXT,
  STEP_UP_INTRO,
  bodyFor,
  loadCurrentEmployer,
  saveCurrentEmployer,
  type CurrentEmployerView,
  type EmployerChange,
} from '@autopilot/app-client/current-employer';
import type { EmployerChoice } from '@autopilot/contracts';
import { keyOf, referenceOf, useQuery, useWrite } from '../data';
import { useStepUp } from '../session/step-up/prompt';
import { OldDataBanner } from '../shell/notes';
import {
  Button,
  Card,
  ErrorState,
  Field,
  Input,
  LoadingState,
  Page,
  PageHeader,
  Stack,
  Text,
} from '../ui';
import { phoneClient } from './sending-screen';
import { WriteNotice } from './write-notice';

export const EMPLOYER_SCREEN = '/more/settings/employer';
const CHOICES: readonly EmployerChoice[] = ['never', 'usual', 'left'];

function useSave(view: CurrentEmployerView, onSaved: () => void) {
  const stepUp = useStepUp();
  const write = useWrite<EmployerChange, unknown>(async (call, change, ctx) => {
    const body = bodyFor(view, change, phoneClient());
    if (body === undefined) return { ok: false, reason: 'invalid' } as const;
    const plain = await saveCurrentEmployer(call, body, false);
    if (!plain.ok || plain.value !== 'needs_step_up') return plain;
    return stepUp.perform(
      {
        label: STEP_UP_INTRO,
        run: (grant) =>
          saveCurrentEmployer(grant === undefined ? call : ctx.callWith(grant), body, true),
      },
      EMPLOYER_SCREEN,
    );
  });
  const run = (change: EmployerChange) => {
    void write.run(change).then((out) => {
      if (out?.ok === true) onSaved();
    });
  };
  return { state: write.state, run };
}

function Row({
  name,
  answer,
  matched,
  onPick,
  onRemove,
}: {
  readonly name: string;
  readonly answer: EmployerChoice;
  readonly matched: string | null;
  readonly onPick: (a: EmployerChoice) => void;
  readonly onRemove: () => void;
}) {
  return (
    <Card>
      <Stack>
        <Text bold>{name}</Text>
        {matched === null ? null : <Text>{matchedText(matched, answer)}</Text>}
        {CHOICES.map((c) => (
          <Button
            key={c}
            variant={c === answer ? 'primary' : 'secondary'}
            onPress={() => {
              onPick(c);
            }}
          >
            {ANSWER_LABEL[c]}
          </Button>
        ))}
        <Button variant="secondary" onPress={onRemove}>
          Remove
        </Button>
      </Stack>
    </Card>
  );
}

function AddForm({ onAdd }: { readonly onAdd: (name: string, a: EmployerChoice) => void }) {
  const [name, setName] = useState('');
  return (
    <Card>
      <Stack>
        <Field label="Employer name">
          <Input
            value={name}
            onChangeText={setName}
            autoCorrect={false}
            autoComplete="off"
            testID="employer-name"
          />
        </Field>
        {CHOICES.map((c) => (
          <Button
            key={c}
            variant="secondary"
            disabled={name.trim() === ''}
            onPress={() => {
              onAdd(name, c);
              setName('');
            }}
          >
            {`Add: ${ANSWER_LABEL[c]}`}
          </Button>
        ))}
      </Stack>
    </Card>
  );
}

function Answers({
  view,
  onChanged,
}: {
  readonly view: CurrentEmployerView;
  readonly onChanged: () => void;
}) {
  const save = useSave(view, onChanged);
  return (
    <Stack>
      <WriteNotice state={save.state} text={EMPLOYER_FAILURE_TEXT} />
      <Text bold accessibilityRole="header">
        {EMPLOYER_QUESTION}
      </Text>
      <Text>{EMPLOYER_HELP}</Text>
      {!view.answered ? <Text>{NOT_ASKED_TEXT}</Text> : null}
      {view.none ? <Text>{NO_EMPLOYER_TEXT}</Text> : null}
      {view.employers.map((e, index) => (
        <Row
          key={String(index)}
          name={e.name}
          answer={e.answer}
          matched={e.matchedCompany ?? null}
          onPick={(answer) => {
            save.run({ kind: 'answer', index, answer });
          }}
          onRemove={() => {
            save.run({ kind: 'remove', index });
          }}
        />
      ))}
      <AddForm
        onAdd={(name, answer) => {
          save.run({ kind: 'add', name, answer });
        }}
      />
      {view.none ? null : (
        <Button
          variant="secondary"
          onPress={() => {
            save.run({ kind: 'none' });
          }}
        >
          {NO_EMPLOYER_LABEL}
        </Button>
      )}
    </Stack>
  );
}

export function EmployerScreen() {
  const query = useQuery<CurrentEmployerView>(keyOf('currentEmployer.get'), loadCurrentEmployer);
  const s = query.state;
  return (
    <Page>
      <PageHeader title="Current employer" description={EMPLOYER_HELP} />
      {s.status === 'loading' ? <LoadingState /> : null}
      {s.status === 'error' ? (
        <ErrorState
          title="We could not load your answers"
          description={EMPLOYER_FAILURE_TEXT[s.reason]}
          reference={referenceOf(s.traceId)}
          onRetry={query.refresh}
        />
      ) : null}
      {s.status === 'ready' && s.old ? (
        <OldDataBanner fetchedAt={s.fetchedAt} now={Date.now()} onRetry={query.refresh} />
      ) : null}
      {s.status === 'ready' ? <Answers view={s.data} onChanged={query.refresh} /> : null}
    </Page>
  );
}
