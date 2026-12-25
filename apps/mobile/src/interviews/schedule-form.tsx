import { useState } from 'react';
import { View } from 'react-native';
import { INTERVIEW_ERROR } from '@autopilot/app-client/interviews';
import { Button, Field, Input, Text, space } from '../ui';
import { scheduleIso } from './time';

/**
 * "Save the time": a date and a 24-hour time, typed in the phone's own zone and sent as UTC
 * (T-927 AC 2). A time that does not read as a real date says so before anything is sent.
 */
export function ScheduleForm({
  itemId,
  disabled,
  pending,
  onSave,
}: {
  readonly itemId: string;
  readonly disabled: boolean;
  readonly pending: boolean;
  readonly onSave: (at: string) => void;
}) {
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [invalid, setInvalid] = useState(false);
  return (
    <View style={{ gap: space.space2 }}>
      <Field label="Interview date" hint="Year-month-day, for example 2026-12-30">
        <Input
          testID={`interview-date-${itemId}`}
          value={date}
          onChangeText={setDate}
          keyboardType="numbers-and-punctuation"
          autoCorrect={false}
          placeholder="YYYY-MM-DD"
        />
      </Field>
      <Field
        label="Interview time"
        hint="24-hour time in your phone's time zone, for example 15:00"
      >
        <Input
          testID={`interview-time-${itemId}`}
          value={time}
          onChangeText={setTime}
          keyboardType="numbers-and-punctuation"
          autoCorrect={false}
          placeholder="HH:MM"
        />
      </Field>
      {invalid ? (
        <Text accessibilityRole="alert" color="danger" testID={`interview-invalid-${itemId}`}>
          {INTERVIEW_ERROR.invalid}
        </Text>
      ) : null}
      <Button
        variant="secondary"
        testID={`interview-save-${itemId}`}
        pending={pending}
        disabled={disabled}
        onPress={() => {
          const at = scheduleIso(date, time);
          setInvalid(at === null);
          if (at !== null) onSave(at);
        }}
      >
        Save the time
      </Button>
    </View>
  );
}
