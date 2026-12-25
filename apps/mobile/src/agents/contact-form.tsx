import { useState } from 'react';
import { View } from 'react-native';
import { Button, Field, Input, Text, space } from '../ui';

export interface NewContact {
  readonly name: string;
  readonly email: string;
  readonly roleTitle: string;
}

/** The add-a-contact form (T-930 D9): the same three fields and limits as web. */
export function ContactForm({
  onAdd,
  disabled,
}: {
  /** Resolves true when the contact was added; the fields clear only then, so a failed add keeps them. */
  readonly onAdd: (contact: NewContact) => Promise<boolean>;
  readonly disabled: boolean;
}) {
  const [name, setName] = useState('');
  const [roleTitle, setRoleTitle] = useState('');
  const [email, setEmail] = useState('');
  const ready = name.trim() !== '' && email.trim() !== '';
  return (
    <View style={{ gap: space.space2 }}>
      <Text variant="lg" accessibilityRole="header">
        Add a contact
      </Text>
      <Field label="Name" required>
        <Input value={name} onChangeText={setName} maxLength={200} autoComplete="off" />
      </Field>
      <Field label="Role (optional)">
        <Input value={roleTitle} onChangeText={setRoleTitle} maxLength={200} autoComplete="off" />
      </Field>
      <Field label="Email address" required>
        <Input
          value={email}
          onChangeText={setEmail}
          maxLength={254}
          keyboardType="email-address"
          autoCapitalize="none"
          autoComplete="off"
        />
      </Field>
      <Button
        disabled={disabled || !ready}
        onPress={() => {
          void onAdd({ name: name.trim(), email: email.trim(), roleTitle: roleTitle.trim() }).then(
            (added) => {
              if (!added) return;
              setName('');
              setRoleTitle('');
              setEmail('');
            },
          );
        }}
      >
        Add contact
      </Button>
    </View>
  );
}
