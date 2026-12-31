/** One resume line and its edit (T-919): the provenance check runs on the phone before anything is sent. */
import { useState } from 'react';
import type { Call, Outcome } from '@autopilot/app-client';
import {
  EDIT_NOT_BACKED,
  MAX_BULLET_CHARS,
  REVIEW_DONE_TEXT,
  UNSAVED_EDIT_SHEET_WARNING,
  applyEdit,
  saveReviewEdit,
  type BulletView,
  type ReviewData,
  type ReviewOutcome,
} from '@autopilot/app-client/review';
import { Badge, Button, Field, InlineStatus, Sheet, Stack, Text, Textarea } from '../ui';
import { useDecision } from './decision';
import { DecisionStatus, SourceFacts } from './parts';

interface EditArgs {
  readonly data: ReviewData;
}

const sendEdit = (call: Call, { data }: EditArgs, key: string): Promise<Outcome<ReviewOutcome>> =>
  saveReviewEdit(call, data.applicationId, data, key);

function Issues({ bullet }: { readonly bullet: BulletView }) {
  if (bullet.issues.length === 0) return null;
  return (
    <Stack gap="2" accessibilityLabel="Problems with this line">
      {bullet.issues.map((i) => (
        <Text key={i.code}>
          <Badge tone="attention">{i.severity === 'block' ? 'Fix needed' : 'Check'}</Badge> {i.text}
        </Text>
      ))}
    </Stack>
  );
}

/** The edit sheet's open state. Closing with a changed, unsaved line asks once; closing again throws the change away (T-745). */
function useEditSheet(original: string, text: string, reset: () => void) {
  const [open, setOpen] = useState(false);
  const [warned, setWarned] = useState(false);
  const start = () => {
    reset();
    setWarned(false);
    setOpen(true);
  };
  const close = () => {
    if (text !== original && !warned) {
      setWarned(true);
      return;
    }
    setWarned(false);
    setOpen(false);
  };
  return { open, warned, start, close };
}

export function Bullet({
  bullet,
  data,
  draftVersion,
  reload,
}: {
  readonly bullet: BulletView;
  readonly data: ReviewData;
  /** The version on screen: the edit names it, so a moved draft is refused, not overwritten. */
  readonly draftVersion: number;
  readonly reload: () => void;
}) {
  const [text, setText] = useState(bullet.text);
  const [local, setLocal] = useState<string | null>(null);
  const sheet = useEditSheet(bullet.text, text, () => {
    setText(bullet.text);
  });
  const edit = useDecision(sendEdit, REVIEW_DONE_TEXT.edit, reload);
  const save = async () => {
    const result = applyEdit(data, bullet.path, text);
    if (!result.ok) {
      setLocal(EDIT_NOT_BACKED);
      return;
    }
    setLocal(null);
    await edit.run({ data: { ...result.data, draftVersion } });
  };
  return (
    <Stack gap="2">
      <Text>{bullet.text}</Text>
      <Issues bullet={bullet} />
      <SourceFacts sources={bullet.sources} />
      <Button variant="ghost" size="sm" onPress={sheet.start}>
        Edit this line
      </Button>
      <DecisionStatus state={edit.state} note={edit.note} />
      <Sheet visible={sheet.open} title="Edit this line" onClose={sheet.close}>
        <Field label="Text" name={`edit-${bullet.path}`}>
          <Textarea value={text} onChangeText={setText} maxLength={MAX_BULLET_CHARS} />
        </Field>
        {sheet.warned ? (
          <InlineStatus tone="danger">{UNSAVED_EDIT_SHEET_WARNING}</InlineStatus>
        ) : null}
        {local === null ? null : <InlineStatus tone="danger">{local}</InlineStatus>}
        <DecisionStatus state={edit.state} note={edit.note} />
        <Button pending={edit.state.status === 'pending'} onPress={() => void save()}>
          Check and save
        </Button>
      </Sheet>
    </Stack>
  );
}
