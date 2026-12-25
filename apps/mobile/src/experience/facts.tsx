/**
 * Facts in the Experience bank (T-922): one fact's row with its badges and actions, and the sheet
 * that adds or edits a fact's text. Wording and badges come from `@autopilot/app-client/experience`;
 * fact text is the user's S2 data, shown and never logged.
 */
import { useState } from 'react';
import type { ExperienceFact } from '@autopilot/contracts';
import { factBadges, type FactBadge } from '@autopilot/app-client/experience';
import { fieldErrors } from '@autopilot/app-client/profiles';
import { Badge, Button, Card, Cluster, Field, Sheet, Stack, Text, Textarea } from '../ui';
import type { BadgeTone } from '../ui';

const TONE: Record<FactBadge['tone'], BadgeTone> = {
  neutral: 'neutral',
  attention: 'attention',
  success: 'success',
};

export interface FactActions {
  readonly toggleVerified: (f: ExperienceFact) => void;
  readonly toggleNever: (f: ExperienceFact) => void;
  readonly edit: (f: ExperienceFact) => void;
  readonly remove: (f: ExperienceFact) => void;
  readonly source: (f: ExperienceFact) => void;
}

function buttonSpecs(
  fact: ExperienceFact,
  actions: FactActions,
): readonly {
  readonly label: string;
  readonly variant: 'secondary' | 'ghost' | 'danger';
  readonly press: () => void;
  readonly testID?: string;
}[] {
  return [
    {
      label: fact.verified ? 'Mark not verified' : 'Verify',
      variant: 'secondary',
      press: () => {
        actions.toggleVerified(fact);
      },
      testID: `fact-verify-${fact.id}`,
    },
    {
      label: fact.neverUse ? 'Allow use' : 'Never use',
      variant: 'secondary',
      press: () => {
        actions.toggleNever(fact);
      },
    },
    {
      label: 'Edit',
      variant: 'ghost',
      press: () => {
        actions.edit(fact);
      },
    },
    ...(fact.hasSource
      ? [
          {
            label: 'Where this came from',
            variant: 'ghost' as const,
            press: () => {
              actions.source(fact);
            },
          },
        ]
      : []),
    {
      label: 'Delete',
      variant: 'danger',
      press: () => {
        actions.remove(fact);
      },
    },
  ];
}

function FactButtons({
  fact,
  actions,
}: {
  readonly fact: ExperienceFact;
  readonly actions: FactActions;
}) {
  const buttons = buttonSpecs(fact, actions);
  return (
    <Cluster>
      {buttons.map((b) => (
        <Button
          key={b.label}
          size="sm"
          variant={b.variant}
          onPress={b.press}
          {...(b.testID === undefined ? {} : { testID: b.testID })}
        >
          {b.label}
        </Button>
      ))}
    </Cluster>
  );
}

export function FactRow({
  fact,
  actions,
}: {
  readonly fact: ExperienceFact;
  readonly actions: FactActions;
}) {
  return (
    <Card>
      <Stack gap="2">
        <Text testID={`fact-text-${fact.id}`}>{fact.text}</Text>
        <Cluster>
          {factBadges(fact).map((b) => (
            <Badge key={b.label} tone={TONE[b.tone]}>
              {b.label}
            </Badge>
          ))}
        </Cluster>
        <FactButtons fact={fact} actions={actions} />
      </Stack>
    </Card>
  );
}

/** Add (fact null) or edit one fact's text. The API's field issues show beside the field. */
export function FactSheet({
  visible,
  fact,
  pending,
  issues,
  onSave,
  onClose,
}: {
  readonly visible: boolean;
  readonly fact: ExperienceFact | null;
  readonly pending: boolean;
  readonly issues: Parameters<typeof fieldErrors>[0];
  readonly onSave: (text: string) => void;
  readonly onClose: () => void;
}) {
  const [text, setText] = useState(fact?.text ?? '');
  const errors = fieldErrors(issues);
  return (
    <Sheet visible={visible} title={fact === null ? 'Add a fact' : 'Edit fact'} onClose={onClose}>
      <Stack gap="3">
        <Field label="What you did" error={errors.text} required>
          <Textarea testID="fact-input" value={text} onChangeText={setText} />
        </Field>
        <Button
          testID="fact-save"
          pending={pending}
          onPress={() => {
            onSave(text.trim());
          }}
        >
          Save
        </Button>
      </Stack>
    </Sheet>
  );
}
