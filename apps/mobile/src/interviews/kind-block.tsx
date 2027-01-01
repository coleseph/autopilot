import { useState } from 'react';
import type { InterviewItem } from '@autopilot/contracts';
import { KIND_CHOICES, kindViewOf, type KindView } from '@autopilot/app-client/interviews';
import { Button, Stack, Text } from '../ui';

function PackText({ view }: { readonly view: KindView }) {
  return (
    <>
      <Text color="textMuted">{view.sourceNote}</Text>
      <Text>{view.expect}</Text>
      <Text>{`Usually ${view.length}.`}</Text>
      <Text bold>{view.planTitle}</Text>
      {view.plan.map((d) => (
        <Text key={d.day}>
          {`Day ${String(d.day)}: ${d.steps.map((s) => `${s.title} (${String(s.minutes)} min)`).join('; ')}`}
        </Text>
      ))}
      <Text bold>What to ask</Text>
      {view.ask.map((a) => (
        <Text key={a}>{`• ${a}`}</Text>
      ))}
      <Text>{view.practice}</Text>
      {view.notes.map((n) => (
        <Text key={n} color="textMuted">
          {n}
        </Text>
      ))}
    </>
  );
}

/**
 * T-845: the kind of interview on the phone: what to expect, what is judged, the plan for the days
 * left, what to ask, and the person's rights for a recorded, AI or automatic step. The kind is a
 * guess until the person chooses one; "Change the kind" lists every kind.
 */
export function KindBlock({
  item,
  now,
  disabled,
  pending,
  onChoose,
}: {
  readonly item: InterviewItem;
  readonly now: Date;
  readonly disabled: boolean;
  readonly pending: boolean;
  readonly onChoose: (kind: (typeof KIND_CHOICES)[number]['id']) => void;
}) {
  const [open, setOpen] = useState(false);
  const view = kindViewOf(item, now);
  return (
    <Stack gap="2" testID={`interview-kind-${item.id}`}>
      <Text variant="lg" bold accessibilityRole="header">
        {view === null ? 'What kind of interview is it?' : view.label}
      </Text>
      {view === null ? (
        <Text color="textMuted">
          We could not tell from the invitation. Pick the kind to get a plan for it.
        </Text>
      ) : (
        <PackText view={view} />
      )}
      <Button
        variant="ghost"
        testID={`interview-kind-toggle-${item.id}`}
        onPress={() => {
          setOpen(!open);
        }}
      >
        {view === null ? 'Choose the kind' : 'Change the kind'}
      </Button>
      {open
        ? KIND_CHOICES.map((k) => (
            <Button
              key={k.id}
              variant="secondary"
              testID={`interview-kind-${item.id}-${k.id}`}
              pending={pending}
              disabled={disabled}
              onPress={() => {
                setOpen(false);
                onChoose(k.id);
              }}
            >
              {k.label}
            </Button>
          ))
        : null}
    </Stack>
  );
}
