import { useState } from 'react';
import type { PrepStory } from '@autopilot/contracts';
import { Badge, Button, Card, Stack, Text } from '../ui';
import { PARTS, PART_LABEL } from './prep-parts';
import { StoryEditSheet } from './story-edit';
import type { PrepAction } from './use-prep-actions';

function StoryText({ story }: { readonly story: PrepStory }) {
  const [facts, setFacts] = useState(false);
  return (
    <>
      <Text variant="lg" bold>
        {story.title}
      </Text>
      {story.edited ? <Badge tone="neutral">Your words</Badge> : null}
      {PARTS.map((p) =>
        story[p] === null ? null : (
          <Text key={p}>
            <Text bold>{`${PART_LABEL[p]}: `}</Text>
            {story[p]}
          </Text>
        ),
      )}
      <Button
        variant="ghost"
        accessibilityState={{ expanded: facts }}
        onPress={() => {
          setFacts(!facts);
        }}
      >
        {`${story.edited ? 'Started from these facts' : 'Source facts'} (${String(story.facts.length)})`}
      </Button>
      {facts ? story.facts.map((f) => <Text key={f.id}>{f.text}</Text>) : null}
    </>
  );
}

/** One story: its parts, the facts it came from, and the two things you can do (edit, hide). */
export function StoryCard({
  story,
  disabled,
  pending,
  run,
}: {
  readonly story: PrepStory;
  readonly disabled: boolean;
  readonly pending: boolean;
  readonly run: (a: PrepAction) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState(false);
  return (
    <Card testID={`story-${story.id}`}>
      <Stack gap="2">
        <StoryText story={story} />
        <Button
          variant="secondary"
          testID={`story-edit-${story.id}`}
          disabled={disabled}
          onPress={() => {
            setEditing(true);
          }}
        >
          Edit in your words
        </Button>
        <Button
          variant="ghost"
          testID={`story-hide-${story.id}`}
          pending={pending}
          disabled={disabled}
          onPress={() => {
            void run({ kind: 'hide', storyId: story.id });
          }}
        >
          Hide this story
        </Button>
      </Stack>
      <StoryEditSheet
        story={story}
        visible={editing}
        pending={pending}
        onClose={() => {
          setEditing(false);
        }}
        onSave={(body) =>
          run({ kind: 'edit', storyId: story.id, body }).then((saved) => {
            if (saved) setEditing(false);
          })
        }
      />
    </Card>
  );
}
