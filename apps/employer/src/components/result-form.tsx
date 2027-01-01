'use client';

/**
 * A form around a server action that answers with a result (create an organisation, invite,
 * accept). The invitation code, when there is one, is shown once here and kept nowhere else: it is
 * in this component's state until the page is left.
 */
import { Button } from '@autopilot/ui';
import { useActionState, type ReactNode } from 'react';
import type { FormResult } from '../app/actions.js';

export function ResultForm({
  action,
  submitLabel,
  tokenLabel = 'Invitation code',
  children,
}: {
  action: (prev: FormResult, form: FormData) => Promise<FormResult>;
  submitLabel: string;
  tokenLabel?: string;
  children: ReactNode;
}) {
  const [state, formAction, pending] = useActionState(action, { ok: true });
  return (
    <form action={formAction} className="ap-stack">
      {children}
      <Button type="submit" disabled={pending}>
        {pending ? 'Working…' : submitLabel}
      </Button>
      {state.message === undefined ? null : (
        <p role={state.ok ? 'status' : 'alert'}>{state.message}</p>
      )}
      {state.token === undefined ? null : (
        <p>
          <label>
            {tokenLabel}
            <input readOnly value={state.token} autoComplete="off" spellCheck={false} />
          </label>
        </p>
      )}
    </form>
  );
}
