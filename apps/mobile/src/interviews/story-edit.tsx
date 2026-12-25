import { useState } from 'react';
import { ScrollView } from 'react-native';
import { PREP_ERROR, type StoryEditBody } from '@autopilot/app-client/interviews';
import type { PrepStory } from '@autopilot/contracts';
import { Button, Field, Input, Sheet, Stack, Text, Textarea } from '../ui';
import { PARTS, PART_LABEL } from './prep-parts';

const TITLE = { min: 3, max: 80 };
const PART_MAX = 1000;

/** What a draft must satisfy before it is sent, the same rules as web's form and the API's. */
export function draftProblem(title: string, parts: Readonly<Record<string, string>>): boolean {
  const t = title.trim();
  if (t.length < TITLE.min || t.length > TITLE.max) return true;
  if ((parts.action ?? '').trim() === '') return true;
  return PARTS.some((p) => (parts[p] ?? '').length > PART_MAX);
}

function PartFields({
  parts,
  onChange,
}: {
  readonly parts: Readonly<Record<string, string>>;
  readonly onChange: (part: string, value: string) => void;
}) {
  return (
    <>
      {PARTS.map((p) => (
        <Field key={p} label={p === 'action' ? `${PART_LABEL[p]} (required)` : PART_LABEL[p]}>
          <Textarea
            testID={`story-${p}`}
            value={parts[p] ?? ''}
            maxLength={PART_MAX}
            onChangeText={(v) => {
              onChange(p, v);
            }}
          />
        </Field>
      ))}
    </>
  );
}

function bodyOf(title: string, parts: Readonly<Record<string, string>>): StoryEditBody {
  const body: StoryEditBody = { title: title.trim(), action: (parts.action ?? '').trim() };
  for (const p of ['situation', 'task', 'result'] as const) {
    const v = (parts[p] ?? '').trim();
    if (v !== '') body[p] = v;
  }
  return body;
}

/**
 * Edit a story in your own words, in a sheet. The draft lives only in this component's memory:
 * it is never logged and never written to disk (T-911 R1). An empty situation, task or result is
 * sent as nothing, so it reads as left out.
 */
export function StoryEditSheet({
  story,
  visible,
  pending,
  onClose,
  onSave,
}: {
  readonly story: PrepStory;
  readonly visible: boolean;
  readonly pending: boolean;
  readonly onClose: () => void;
  readonly onSave: (body: StoryEditBody) => Promise<void>;
}) {
  const [title, setTitle] = useState(story.title);
  const [parts, setParts] = useState<Record<string, string>>(
    Object.fromEntries(PARTS.map((p) => [p, story[p] ?? ''])),
  );
  const [invalid, setInvalid] = useState(false);
  const save = () => {
    if (draftProblem(title, parts)) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    void onSave(bodyOf(title, parts));
  };
  return (
    <Sheet visible={visible} title="Edit in your words" onClose={onClose}>
      <ScrollView keyboardShouldPersistTaps="handled">
        <Stack gap="2">
          <Field label="Title" hint="3 to 80 characters">
            <Input
              testID="story-title"
              value={title}
              onChangeText={setTitle}
              maxLength={TITLE.max}
            />
          </Field>
          <PartFields
            parts={parts}
            onChange={(p, v) => {
              setParts({ ...parts, [p]: v });
            }}
          />
          {invalid ? (
            <Text accessibilityRole="alert" color="danger" testID="story-invalid">
              {PREP_ERROR.invalid}
            </Text>
          ) : null}
          <Button testID="story-save" pending={pending} onPress={save}>
            Save my words
          </Button>
        </Stack>
      </ScrollView>
    </Sheet>
  );
}
