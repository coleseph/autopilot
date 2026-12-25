import { View } from 'react-native';
import { updateProfile, type ProfileSettings } from '@autopilot/app-client/profiles';
import type { Profile } from '@autopilot/contracts';
import { Button, Field, Input, Select, Text, space } from '../ui';
import { WriteNote } from '../shell/notes';
import { AUTONOMY_OPTIONS, NAME_MAX } from './create-input';
import { settingsForm, settingsInput, type SettingsForm } from './settings-input';
import { useDiscardGuard } from './use-discard-guard';
import { useProfileForm } from './use-profile-form';

const NUMBER_FIELDS = [
  ['dailyCap', 'Daily limit', '1 to 25. Leave blank to use your account limit.', 3],
  ['weeklyCap', 'Weekly limit', '1 to 100. Leave blank to use your account limit.', 3],
  [
    'fitThreshold',
    'Minimum fit',
    '50 to 100. Jobs scoring below this are not prepared. Leave blank for the default.',
    3,
  ],
] as const;

/** One profile's settings, the same six fields as web, with the discard guard (T-921 D4 to D6). */
export function SettingsFormView({
  profile,
  reload,
}: {
  readonly profile: Profile;
  readonly reload: () => void;
}) {
  const archived = profile.archivedAt !== null;
  const form = useProfileForm<SettingsForm, ProfileSettings, Profile>(
    settingsForm(profile),
    settingsInput,
    (call, input) => updateProfile(call, profile.id, input),
    reload,
  );
  useDiscardGuard(form.dirty);
  return (
    <View style={{ gap: space.space2 }}>
      <Text variant="lg" accessibilityRole="header">
        Settings
      </Text>
      {form.notice === null ? null : <Text accessibilityLiveRegion="polite">{form.notice}</Text>}
      <WriteNote state={form.state} />
      <SettingsFields form={form} archived={archived} />
      {archived ? (
        <Text>This profile is archived and cannot be changed.</Text>
      ) : (
        <Button
          disabled={form.saving}
          onPress={() => {
            void form.submit();
          }}
        >
          Save settings
        </Button>
      )}
    </View>
  );
}

function NumberFields({
  values,
  errors,
  set,
  archived,
}: {
  readonly values: SettingsForm;
  readonly errors: Readonly<Record<string, string>>;
  readonly set: (key: keyof SettingsForm, value: string) => void;
  readonly archived: boolean;
}) {
  return (
    <>
      {NUMBER_FIELDS.map(([key, label, hint, max]) => (
        <Field key={key} label={label} hint={hint} error={errors[key]}>
          <Input
            value={values[key]}
            onChangeText={(v) => {
              set(key, v);
            }}
            keyboardType="number-pad"
            maxLength={max}
            editable={!archived}
          />
        </Field>
      ))}
    </>
  );
}

function SettingsFields({
  form,
  archived,
}: {
  readonly form: Pick<
    ReturnType<typeof useProfileForm<SettingsForm, ProfileSettings, Profile>>,
    'values' | 'errors' | 'set'
  >;
  readonly archived: boolean;
}) {
  const { values, errors, set } = form;
  return (
    <>
      <Field label="Name" required error={errors.name}>
        <Input
          value={values.name}
          onChangeText={(v) => {
            set('name', v);
          }}
          maxLength={NAME_MAX}
          editable={!archived}
          autoComplete="off"
        />
      </Field>
      {values.autonomy === 'auto' ? (
        <Text>How applications are sent: Auto (change it on the website)</Text>
      ) : (
        <Field label="How applications are sent" error={errors.autonomy}>
          <Select
            options={AUTONOMY_OPTIONS}
            value={values.autonomy}
            onChange={(v) => {
              set('autonomy', v);
            }}
          />
        </Field>
      )}
      <NumberFields values={values} errors={errors} set={set} archived={archived} />
      <Field
        label="Contact email for this profile"
        hint="Optional. Must be a plus address of your account email."
        error={errors.contactEmailOverride}
      >
        <Input
          value={values.contactEmailOverride}
          onChangeText={(v) => {
            set('contactEmailOverride', v);
          }}
          keyboardType="email-address"
          autoCapitalize="none"
          autoComplete="off"
          editable={!archived}
        />
      </Field>
    </>
  );
}
