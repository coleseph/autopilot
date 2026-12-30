/**
 * The answers bank on the phone (T-923): the reusable answers to application questions, over the
 * shared rules in `@autopilot/app-client/answers`. An answer is S2, so it shows masked until the
 * person taps Reveal and can be copied only through the sensitive clipboard (`SensitiveValue`).
 * Changing one starts from an empty box, so a saved answer is never put back into a field that a
 * screenshot or the keyboard could pick up. Every change is one write per tap (`useWrite`).
 */
import { useState } from 'react';
import type { AnswerItem } from '@autopilot/contracts';
import {
  NOTICE_TEXT,
  answerRow,
  loadAnswers,
  saveAnswer,
  sortAnswers,
  unansweredStandard,
  type StandardQuestion,
} from '@autopilot/app-client/answers';
import { keyOf, useQuery, useWrite } from '../data';
import { StateView } from '../shell/state-view';
import { SensitiveValue } from '../security/sensitive-value';
import { Button, Card, Field, RadioGroup, Section, Sheet, Stack, Text } from '../ui';
import { AnswerInput } from './answer-input';
import { SectionFrame, type AnswersSection } from './common';

export const ANSWERS_KEY = keyOf('answers.bank');

interface Editing {
  readonly intentKey: string;
  readonly label: string;
  readonly yesNo: boolean;
  readonly hint?: string | undefined;
  readonly replaces: boolean;
}

const YES_NO = [
  { value: 'yes', label: 'Yes' },
  { value: 'no', label: 'No' },
] as const;

function EditSheet({
  editing,
  pending,
  onSave,
  onClose,
}: {
  readonly editing: Editing;
  readonly pending: boolean;
  readonly onSave: (value: string) => void;
  readonly onClose: () => void;
}) {
  const [value, setValue] = useState('');
  const text = value.trim();
  return (
    <Sheet visible title={editing.label} onClose={onClose}>
      <Stack gap="3">
        {editing.replaces ? (
          <Text color="textMuted">Type the new answer. It replaces the one you saved.</Text>
        ) : null}
        {editing.yesNo ? (
          <RadioGroup legend="Your answer" options={YES_NO} value={undefined} onChange={onSave} />
        ) : (
          <>
            <Field
              label="Your answer"
              {...(editing.hint === undefined ? {} : { hint: editing.hint })}
            >
              <AnswerInput value={value} onChangeText={setValue} multiline maxLength={2000} />
            </Field>
            <Button
              pending={pending}
              disabled={text === ''}
              onPress={() => {
                onSave(text);
              }}
            >
              Save answer
            </Button>
          </>
        )}
      </Stack>
    </Sheet>
  );
}

function AnswerCard({ item, onEdit }: { readonly item: AnswerItem; readonly onEdit: () => void }) {
  const row = answerRow(item);
  return (
    <Card>
      <Stack gap="2">
        <SensitiveValue label={row.label} value={row.value} level="S2" copyable />
        <Text variant="sm" color="textMuted">
          {`${row.source}. ${row.confirmed}.`}
        </Text>
        <Button size="sm" variant="secondary" onPress={onEdit}>
          {`Change answer for ${row.label}`}
        </Button>
      </Stack>
    </Card>
  );
}

function Standard({
  questions,
  onAnswer,
}: {
  readonly questions: readonly StandardQuestion[];
  readonly onAnswer: (q: StandardQuestion) => void;
}) {
  if (questions.length === 0) return null;
  return (
    <Section title="Questions most forms ask" description="Answer these once and they are reused.">
      {questions.map((q) => (
        <Card key={q.intentKey}>
          <Stack gap="2">
            <Text>{q.label}</Text>
            <Button
              size="sm"
              variant="secondary"
              onPress={() => {
                onAnswer(q);
              }}
            >
              {`Answer: ${q.label}`}
            </Button>
          </Stack>
        </Card>
      ))}
    </Section>
  );
}

function useBank() {
  const query = useQuery(ANSWERS_KEY, loadAnswers);
  const [notice, setNotice] = useState<string | null>(null);
  const write = useWrite((call, a: { intentKey: string; value: string }) =>
    saveAnswer(call, a.intentKey, a.value),
  );
  const save = async (a: { intentKey: string; value: string }): Promise<boolean> => {
    const out = await write.run(a);
    if (out?.ok !== true) return false;
    setNotice(NOTICE_TEXT.answer_saved ?? null);
    query.refresh();
    return true;
  };
  return { query, write, notice, save };
}

function Bank({
  items,
  onEdit,
}: {
  readonly items: readonly AnswerItem[];
  readonly onEdit: (e: Editing) => void;
}) {
  return (
    <Stack gap="3">
      {items.length === 0 ? (
        <StateView
          kind="empty"
          title="No saved answers yet"
          description="Answers you give on applications are saved here and reused."
        />
      ) : null}
      {sortAnswers(items).map((item) => (
        <AnswerCard
          key={item.intentKey}
          item={item}
          onEdit={() => {
            onEdit({
              intentKey: item.intentKey,
              label: item.label,
              yesNo: item.answerType === 'yes_no',
              replaces: true,
            });
          }}
        />
      ))}
      <Standard
        questions={unansweredStandard(items)}
        onAnswer={(q) => {
          onEdit({
            intentKey: q.intentKey,
            label: q.label,
            yesNo: q.type === 'yes_no',
            hint: q.hint,
            replaces: false,
          });
        }}
      />
    </Stack>
  );
}

export function AnswersScreen({
  onSelectSection,
}: {
  readonly onSelectSection: (s: AnswersSection) => void;
}) {
  const { query, write, notice, save } = useBank();
  const [editing, setEditing] = useState<Editing | null>(null);
  return (
    <>
      <SectionFrame
        query={query}
        testID="answers-ready"
        title="Answers"
        description="Reusable answers to application questions."
        section="answers"
        onSelectSection={onSelectSection}
        notice={notice}
        write={write.state}
      >
        {(items) => <Bank items={items} onEdit={setEditing} />}
      </SectionFrame>
      {editing === null ? null : (
        <EditSheet
          key={editing.intentKey}
          editing={editing}
          pending={write.state.status === 'pending'}
          onClose={() => {
            setEditing(null);
          }}
          onSave={(value) =>
            void save({ intentKey: editing.intentKey, value }).then((ok) => {
              if (ok) setEditing(null);
            })
          }
        />
      )}
    </>
  );
}
