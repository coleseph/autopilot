'use client';

/**
 * The closing date. The employer picks a day, and the job closes at the end of that day where they
 * are: the browser turns the day into the moment the API stores. Until the page has loaded its
 * script the stored moment is sent back unchanged, so a save can never drop a date by accident.
 */
import { Field, Input } from '@autopilot/ui';
import { useEffect, useState } from 'react';

const pad = (n: number): string => String(n).padStart(2, '0');

export const dayOf = (iso: string): string => {
  const d = new Date(iso);
  return `${String(d.getFullYear()).padStart(4, '0')}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
/** The last second of a local day, or '' for no date. */
export const endOfDay = (day: string): string => {
  const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(day);
  if (m === null) return '';
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59).toISOString();
};

export function ClosingDate({ initial }: { initial: string | null }) {
  const [moment, setMoment] = useState(initial ?? '');
  const [day, setDay] = useState('');
  useEffect(() => {
    // The day depends on the visitor's time zone, which the server does not know.
    setDay(initial === null ? '' : dayOf(initial));
  }, [initial]);
  return (
    <>
      <input type="hidden" name="closingAt" value={moment} />
      <Field
        label="Closing date"
        hint="Leave it empty to keep the job open. It closes at the end of that day, your time."
      >
        <Input
          type="date"
          value={day}
          onChange={(e) => {
            setDay(e.target.value);
            setMoment(endOfDay(e.target.value));
          }}
        />
      </Field>
    </>
  );
}
