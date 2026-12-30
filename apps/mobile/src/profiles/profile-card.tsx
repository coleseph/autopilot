import { View } from 'react-native';
import { profileCard } from '@autopilot/app-client/profiles';
import type { Profile } from '@autopilot/contracts';
import { Badge, Button, Card, Text, space } from '../ui';

export type RowAction = 'duplicate' | 'make_default' | 'archive';

/** One profile as web's list shows it, with the row actions web offers on the same cards. */
export function ProfileCardRow({
  profile,
  onAction,
  onOpen,
  disabled,
}: {
  readonly profile: Profile;
  readonly onAction: (action: RowAction, id: string) => void;
  /** Opens the profile screen; absent until that screen exists (T-921 part 2). */
  readonly onOpen?: ((id: string) => void) | undefined;
  readonly disabled: boolean;
}) {
  const card = profileCard(profile);
  return (
    <Card>
      <View style={{ gap: space.space1 }}>
        {onOpen === undefined ? (
          <Text bold>{card.name}</Text>
        ) : (
          <Text
            bold
            accessibilityRole="link"
            accessibilityLabel={`Open ${card.name}`}
            onPress={() => {
              onOpen(card.id);
            }}
          >
            {card.name}
          </Text>
        )}
        <View style={{ flexDirection: 'row', gap: space.space2 }}>
          {card.isDefault ? <Badge>Default</Badge> : null}
          {card.archived ? <Badge tone="attention">Archived</Badge> : null}
        </View>
        <Text variant="sm">{card.autonomy}</Text>
        <Text variant="sm">{card.caps}</Text>
        <Text variant="sm">
          {card.titles} {card.resumes}
        </Text>
        {card.archived ? null : <RowButtons card={card} onAction={onAction} disabled={disabled} />}
      </View>
    </Card>
  );
}

function RowButtons({
  card,
  onAction,
  disabled,
}: {
  readonly card: ReturnType<typeof profileCard>;
  readonly onAction: (action: RowAction, id: string) => void;
  readonly disabled: boolean;
}) {
  const act = (action: RowAction, label: string, tone: 'secondary' = 'secondary') => (
    <Button
      key={action}
      variant={tone}
      size="sm"
      disabled={disabled}
      accessibilityLabel={`${label}: ${card.name}`}
      onPress={() => {
        onAction(action, card.id);
      }}
    >
      {label}
    </Button>
  );
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.space2 }}>
      {act('duplicate', 'Duplicate')}
      {card.isDefault ? null : act('make_default', 'Make default')}
      {card.isDefault ? null : act('archive', 'Archive')}
    </View>
  );
}
