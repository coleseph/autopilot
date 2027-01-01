import { View } from 'react-native';
import {
  CAREER_STAGE_CHOICES,
  COMPANY_SIZES,
  WORK_MODES,
  WORK_TYPES,
  savePreferences,
  type PreferencesBody,
} from '@autopilot/app-client/profiles';
import type { Preferences } from '@autopilot/contracts';
import { WriteNote } from '../shell/notes';
import { Button, Checkbox, Field, Input, RadioGroup, Text, Textarea, space } from '../ui';
import {
  preferencesForm,
  preferencesInput,
  toggled,
  type PreferencesForm,
} from './preferences-input';
import { useDiscardGuard } from './use-discard-guard';
import { useProfileForm } from './use-profile-form';

type Set = (key: keyof PreferencesForm, value: string) => void;
interface Part {
  readonly values: PreferencesForm;
  readonly errors: Readonly<Record<string, string>>;
  readonly set: Set;
}

const TRI = [
  { value: '', label: 'Not set' },
  { value: 'yes', label: 'Yes' },
  { value: 'no', label: 'No' },
];
const STAGES = [
  { value: '', label: 'Not said' },
  ...CAREER_STAGE_CHOICES.map(([value, label]) => ({ value, label })),
];
const BASIS = [
  { value: 'base', label: 'Base pay' },
  { value: 'total', label: 'Total pay' },
];

/** One profile's job preferences: every field web has, saved all at once (T-921 D8). */
export function PreferencesFormView({
  profileId,
  preferences,
  reload,
}: {
  readonly profileId: string;
  readonly preferences: Preferences;
  readonly reload: () => void;
}) {
  const form = useProfileForm<PreferencesForm, PreferencesBody, Preferences>(
    preferencesForm(preferences),
    preferencesInput,
    (call, input) => savePreferences(call, profileId, input),
    reload,
  );
  useDiscardGuard(form.dirty);
  return (
    <View style={{ gap: space.space2 }}>
      {form.notice === null ? null : <Text accessibilityLiveRegion="polite">{form.notice}</Text>}
      <WriteNote state={form.state} />
      <PayFields values={form.values} errors={form.errors} set={form.set} />
      <WorkFields values={form.values} errors={form.errors} set={form.set} />
      <ListFields values={form.values} errors={form.errors} set={form.set} />
      <Button
        disabled={form.saving}
        onPress={() => {
          void form.submit();
        }}
      >
        Save preferences
      </Button>
    </View>
  );
}

function PayFields({ values, errors, set }: Part) {
  return (
    <>
      <Field
        label="Pay floor"
        hint="The least you would take, a whole number."
        error={errors.compFloor}
      >
        <Input
          value={values.compFloor}
          onChangeText={(v) => {
            set('compFloor', v);
          }}
          keyboardType="number-pad"
        />
      </Field>
      <Field label="Pay target" hint="What you are aiming for." error={errors.compTarget}>
        <Input
          value={values.compTarget}
          onChangeText={(v) => {
            set('compTarget', v);
          }}
          keyboardType="number-pad"
        />
      </Field>
      <Field label="Currency" hint="Three letters, such as USD." error={errors.compCurrency}>
        <Input
          value={values.compCurrency}
          onChangeText={(v) => {
            set('compCurrency', v);
          }}
          maxLength={3}
          autoCapitalize="characters"
        />
      </Field>
      <RadioGroup
        legend="Pay is"
        options={BASIS}
        value={values.compBasis}
        onChange={(v) => {
          set('compBasis', v);
        }}
        error={errors.compBasis}
      />
    </>
  );
}

function WorkFields({ values, errors, set }: Part) {
  const modes = WORK_MODES.map(([k]) => k as string);
  const types = WORK_TYPES.map(([k]) => k as string);
  return (
    <>
      <Text bold>Work modes</Text>
      {WORK_MODES.map(([key, label]) => (
        <Checkbox
          key={key}
          label={label}
          checked={values.workModes.split(',').includes(key)}
          onChange={(on) => {
            set('workModes', toggled(values.workModes, modes, key, on));
          }}
        />
      ))}
      <Text bold>Kind of work</Text>
      {WORK_TYPES.map(([key, label]) => (
        <Checkbox
          key={key}
          label={label}
          checked={values.workTypes.split(',').includes(key)}
          onChange={(on) => {
            set('workTypes', toggled(values.workTypes, types, key, on));
          }}
        />
      ))}
      <Text bold>Company sizes</Text>
      {COMPANY_SIZES.map((size) => (
        <Checkbox
          key={size}
          label={`${size} people`}
          checked={values.companySizes.split(',').includes(size)}
          onChange={(on) => {
            set('companySizes', toggled(values.companySizes, COMPANY_SIZES, size, on));
          }}
        />
      ))}
      <RelocationFields values={values} errors={errors} set={set} />
      <RadioGroup
        legend="Need visa sponsorship"
        options={TRI}
        value={values.visaSponsorshipNeeded}
        onChange={(v) => {
          set('visaSponsorshipNeeded', v);
        }}
        error={errors.visaSponsorshipNeeded}
      />
    </>
  );
}

function RelocationFields({ values, errors, set }: Part) {
  return (
    <>
      <RadioGroup
        legend="Open to relocating"
        options={TRI}
        value={values.relocationOk}
        onChange={(v) => {
          set('relocationOk', v);
        }}
        error={errors.relocationOk}
      />
      <Text>
        We look anywhere in the countries of the places you list, and at remote jobs. To look in
        another country, add a place there.
      </Text>
    </>
  );
}

function StageFields({ values, errors, set }: Part) {
  return (
    <>
      <RadioGroup
        legend="Where are you now?"
        options={STAGES}
        value={values.careerStage}
        onChange={(v) => {
          set('careerStage', v);
        }}
        error={errors.careerStage}
      />
      <Field
        label="Month you finish or finished studying"
        hint="Year and month, such as 2027-05. Leave empty if it does not apply."
        error={errors.graduation}
      >
        <Input
          value={values.graduation}
          onChangeText={(v) => {
            set('graduation', v);
          }}
          autoCapitalize="none"
        />
      </Field>
    </>
  );
}

function ListFields({ values, errors, set }: Part) {
  return (
    <>
      <Field
        label="Locations"
        hint="One per line. Add a radius in miles after a vertical bar, such as Austin, TX | 25."
        error={errors.locations}
      >
        <Textarea
          value={values.locations}
          onChangeText={(v) => {
            set('locations', v);
          }}
        />
      </Field>
      <Field label="Industries" hint="One per line." error={errors.industries}>
        <Textarea
          value={values.industries}
          onChangeText={(v) => {
            set('industries', v);
          }}
        />
      </Field>
      <Field label="Companies to skip" hint="One per line." error={errors.excludedCompanyNames}>
        <Textarea
          value={values.excludedCompanyNames}
          onChangeText={(v) => {
            set('excludedCompanyNames', v);
          }}
        />
      </Field>
      <StageFields values={values} errors={errors} set={set} />
      <Field
        label="Earliest start date"
        hint="Year-month-day, such as 2027-02-01."
        error={errors.startDate}
      >
        <Input
          value={values.startDate}
          onChangeText={(v) => {
            set('startDate', v);
          }}
          autoCapitalize="none"
        />
      </Field>
    </>
  );
}
