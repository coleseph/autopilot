import { View } from 'react-native';
import { RESOLUTION_TEXT, intentLabel } from '@autopilot/app-client/profiles';
import { WriteNote } from '../shell/notes';
import { AnswerInput } from '../answers/answer-input';
import { Badge, Button, Card, Field, Text, space } from '../ui';
import { OVERRIDE_MAX } from './override-input';
import { useOverride } from './use-override';

export interface IntentRow {
  readonly key: string;
  readonly kind: string;
}

/** One question this profile may answer differently (T-921 D9): Save and Clear, never showing the old answer. */
export function OverrideRow({
  profileId,
  row,
  text,
  onText,
  reload,
}: {
  readonly profileId: string;
  readonly row: IntentRow;
  readonly text: string;
  readonly onText: (value: string) => void;
  readonly reload: () => void;
}) {
  const o = useOverride(profileId, row.key, text, onText, reload);
  const label = intentLabel(row.key);
  return (
    <Card>
      <View style={{ gap: space.space2 }}>
        <Text bold accessibilityRole="header">
          {label}
        </Text>
        <Text variant="sm">{RESOLUTION_TEXT[row.kind] ?? 'Answered from your account.'}</Text>
        {row.kind === 'profile_override' ? <Badge>Overridden</Badge> : null}
        {o.notice === null ? null : <Text accessibilityLiveRegion="polite">{o.notice}</Text>}
        <WriteNote state={o.save.state} />
        <WriteNote state={o.clear.state} />
        <Field label={`Answer for ${label}`} error={o.error}>
          <AnswerInput value={text} onChangeText={onText} multiline maxLength={OVERRIDE_MAX} />
        </Field>
        <View style={{ flexDirection: 'row', gap: space.space2 }}>
          <Button
            variant="secondary"
            size="sm"
            disabled={o.busy}
            accessibilityLabel={`Save answer: ${label}`}
            onPress={() => {
              void o.onSave();
            }}
          >
            Save
          </Button>
          {row.kind === 'profile_override' ? (
            <Button
              variant="secondary"
              size="sm"
              disabled={o.busy}
              accessibilityLabel={`Clear answer: ${label}`}
              onPress={() => {
                void o.onClear();
              }}
            >
              Clear
            </Button>
          ) : null}
        </View>
      </View>
    </Card>
  );
}
