'use client';

/**
 * The time zone select. Until a zone has been saved it starts on the browser's own zone (the API
 * can only default to UTC); once one is saved, it shows that and never second-guesses it.
 */
import { useEffect, useRef, type SelectHTMLAttributes } from 'react';

export function TimezoneSelect({
  options,
  value,
  saved,
  ...rest
}: Omit<SelectHTMLAttributes<HTMLSelectElement>, 'value' | 'defaultValue' | 'children'> & {
  readonly options: readonly string[];
  readonly value: string;
  /** True when the user has saved a zone. */
  readonly saved: boolean;
}) {
  const ref = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    if (saved || ref.current === null) return;
    const browser = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (options.includes(browser)) ref.current.value = browser;
  }, [saved, options]);
  return (
    <select {...rest} ref={ref} className="ap-select" defaultValue={value}>
      {options.map((z) => (
        <option key={z} value={z}>
          {z.replaceAll('_', ' ')}
        </option>
      ))}
    </select>
  );
}
