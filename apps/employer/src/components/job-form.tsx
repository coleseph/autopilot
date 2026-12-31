'use client';

/**
 * A form around a job action. It submits by hand rather than with `<form action>`, because React
 * clears the fields of such a form when the action answers, and a refused save must not lose what
 * was typed. Problems are listed at the top, where the focus goes.
 */
import { Button, ErrorSummary } from '@autopilot/ui';
import { startTransition, useActionState, type ReactNode } from 'react';
import type { JobResult } from '../app/job-actions.js';

export function JobForm({
  action,
  submitLabel,
  variant = 'primary',
  ids,
  children,
}: {
  action: (prev: JobResult, form: FormData) => Promise<JobResult>;
  submitLabel: string;
  variant?: 'primary' | 'secondary' | 'danger';
  ids: Readonly<Record<string, string>>;
  children?: ReactNode;
}) {
  const [state, dispatch, pending] = useActionState(action, { ok: true });
  return (
    <form
      className="ap-stack"
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        startTransition(() => {
          dispatch(data);
        });
      }}
    >
      {state.issues === undefined ? null : (
        <ErrorSummary errors={state.issues.map((i) => ({ message: i.text }))} focusKey={state} />
      )}
      {Object.entries(ids).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      {children}
      <div className="ap-form-actions">
        <Button type="submit" variant={variant} disabled={pending}>
          {pending ? 'Working…' : submitLabel}
        </Button>
        {state.message === undefined || pending ? null : (
          <span role={state.ok ? 'status' : 'alert'}>{state.message}</span>
        )}
      </div>
    </form>
  );
}
