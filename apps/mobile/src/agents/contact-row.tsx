import { View } from 'react-native';
import type { ContactView } from '@autopilot/app-client/contacts';
import { Badge, Button, Card, Text, space } from '../ui';

const BUCKET: Readonly<Record<NonNullable<ContactView['roleBucket']>, string>> = {
  hiring_manager: 'Hiring manager',
  recruiter: 'Recruiter',
  team_member: 'Team member',
  role_address: 'Role address',
};

/** One contact, with web's words. The address is shown as the API sends it (masked if discovered). */
export function ContactRow({
  contact: c,
  onSuppress,
  disabled,
}: {
  readonly contact: ContactView;
  readonly onSuppress: (id: string) => void;
  readonly disabled: boolean;
}) {
  return (
    <Card>
      <View style={{ gap: space.space1 }}>
        <Text bold>
          {c.name}
          {c.roleTitle === null ? '' : `, ${c.roleTitle}`}
        </Text>
        <View style={{ flexDirection: 'row', gap: space.space2 }}>
          {c.roleBucket === null ? null : <Badge>{BUCKET[c.roleBucket]}</Badge>}
          {c.suppressed ? <Badge tone="attention">Do not contact</Badge> : null}
        </View>
        <Text variant="sm">
          {c.email === null ? 'No public email address found.' : c.email}
          {c.source === 'company_page' ? ' Found on the company website.' : ' Added by you.'}
        </Text>
        {c.suppressed || !c.hasEmail ? null : (
          <Button
            variant="secondary"
            disabled={disabled}
            onPress={() => {
              onSuppress(c.id);
            }}
          >
            They asked not to be contacted
          </Button>
        )}
      </View>
    </Card>
  );
}
