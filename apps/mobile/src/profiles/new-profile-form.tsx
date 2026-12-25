import { useState } from 'react';
import { View } from 'react-native';
import { Button, Field, Input, Select, Text, space } from '../ui';
import {
  AUTONOMY_OPTIONS,
  EMPTY_CREATE,
  NAME_MAX,
  createInput,
  type CreateForm,
} from './create-input';
import type { NewProfile } from '@autopilot/app-client/profiles';

/** The "Create a profile" form (T-921 D3): the same four fields as web. */
export function NewProfileForm({
  onCreate,
  disabled,
  serverErrors,
}: {
  /** Resolves true when the profile was created; the fields clear only then. */
  readonly onCreate: (input: NewProfile) => Promise<boolean>;
  readonly disabled: boolean;
  /** Field messages the API sent back for the last attempt. */
  readonly serverErrors: Readonly<Record<string, string>>;
}) {
  const [form, setForm] = useState<CreateForm>(EMPTY_CREATE);
  const [local, setLocal] = useState<Readonly<Record<string, string>>>({});
  const set = (key: keyof CreateForm) => (value: string) => {
    setForm((f) => ({ ...f, [key]: value }));
  };
  const errors = { ...serverErrors, ...local };
  const submit = () => {
    const built = createInput(form);
    setLocal(built.ok ? {} : built.errors);
    if (!built.ok) return;
    void onCreate(built.input).then((created) => {
      if (created) setForm(EMPTY_CREATE);
    });
  };
  return (
    <View style={{ gap: space.space2 }}>
      <Text variant="lg" accessibilityRole="header">
        Create a profile
      </Text>
      <Field label="Name" required error={errors.name}>
        <Input
          value={form.name}
          onChangeText={set('name')}
          maxLength={NAME_MAX}
          autoComplete="off"
        />
      </Field>
      <Field label="How applications are sent" error={errors.autonomy}>
        <Select options={AUTONOMY_OPTIONS} value={form.autonomy} onChange={set('autonomy')} />
      </Field>
      <LimitFields form={form} errors={errors} set={set} />
      <Button disabled={disabled} onPress={submit}>
        Create profile
      </Button>
    </View>
  );
}

function LimitFields({
  form,
  errors,
  set,
}: {
  readonly form: CreateForm;
  readonly errors: Readonly<Record<string, string>>;
  readonly set: (key: keyof CreateForm) => (value: string) => void;
}) {
  return (
    <>
      <Field
        label="Daily limit"
        hint="1 to 25. Leave blank to use your account limit."
        error={errors.dailyCap}
      >
        <Input
          value={form.dailyCap}
          onChangeText={set('dailyCap')}
          keyboardType="number-pad"
          maxLength={3}
        />
      </Field>
      <Field
        label="Weekly limit"
        hint="1 to 100. Leave blank to use your account limit."
        error={errors.weeklyCap}
      >
        <Input
          value={form.weeklyCap}
          onChangeText={set('weeklyCap')}
          keyboardType="number-pad"
          maxLength={3}
        />
      </Field>
    </>
  );
}
