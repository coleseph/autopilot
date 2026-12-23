import type { ReactNode } from 'react';

/** A labelled form field with its hint and its API error beside it (docs/plan/07_UX_SPEC.md). */
export function Field({
  id,
  label,
  hint,
  error,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  error: string | undefined;
  children: ReactNode;
}) {
  return (
    <p>
      <label htmlFor={id}>{label}</label> {children}
      {hint === undefined ? null : <span id={`${id}-hint`}> {hint}</span>}
      {error === undefined ? null : (
        <span id={`${id}-err`} role="alert">
          {' '}
          {error}
        </span>
      )}
    </p>
  );
}

export const describedBy = (id: string, hint: boolean, error: string | undefined) => {
  const ids = [hint ? `${id}-hint` : '', error === undefined ? '' : `${id}-err`].filter(Boolean);
  return ids.length === 0 ? undefined : ids.join(' ');
};
