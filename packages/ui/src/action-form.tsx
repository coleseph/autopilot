'use client';

/**
 * A form around a server action (T-719 section 7.9): React 19 `useActionState`, a pending submit
 * button, an inline status, field errors delivered to named `Field`s, an error summary that takes
 * focus on failure, and a toast with the result. No navigation, so scroll position is kept. It
 * replaces the redirect plus query-string banner pattern.
 */
import { useActionState, useEffect, useRef, type ReactNode } from 'react';
import { Button } from './components.js';
import { ErrorSummary, FormErrorsContext } from './field.js';
import { InlineStatus } from './controls.js';
import { useToast } from './toast.js';

export interface ActionResult {
  readonly ok: boolean;
  /** Plain-language result, shown inline and as a toast. Never an exception message. */
  readonly message?: string;
  /** Error text per field name (see `fieldErrorsFrom`). */
  readonly fieldErrors?: Readonly<Record<string, string>>;
  /** Problems that belong to no field. */
  readonly summary?: readonly string[];
}

export function ActionForm({
  action,
  submitLabel,
  initial = { ok: true },
  className,
  variant = 'primary',
  pendingText = 'Saving…',
  disabled = false,
  children,
}: {
  readonly action: (previous: ActionResult, formData: FormData) => Promise<ActionResult>;
  readonly submitLabel: string;
  readonly initial?: ActionResult;
  readonly className?: string;
  /** `secondary` for a quiet action beside a primary one (a skip next to an add), `danger` for ending or removing. */
  readonly variant?: 'primary' | 'secondary' | 'danger';
  readonly pendingText?: string;
  /** Keeps the submit button off, for an action the user cannot take yet. */
  readonly disabled?: boolean;
  readonly children: ReactNode;
}) {
  const [state, formAction, pending] = useActionState(action, initial);
  const toast = useToast();
  const seen = useRef(initial);
  useEffect(() => {
    if (state === seen.current) return;
    seen.current = state;
    if (state.message) toast({ tone: state.ok ? 'success' : 'danger', title: state.message });
  }, [state, toast]);
  const fieldErrors = state.fieldErrors ?? {};
  const problems = [
    ...Object.entries(fieldErrors).map(([name, message]) => ({ name, message })),
    ...(state.summary ?? []).map((message) => ({ message })),
  ];
  return (
    <form action={formAction} className={className} noValidate>
      {!state.ok ? <ErrorSummary errors={problems} focusKey={state} /> : null}
      <FormErrorsContext value={fieldErrors}>{children}</FormErrorsContext>
      <div className="ap-form-actions">
        <Button type="submit" variant={variant} pending={pending} disabled={disabled}>
          {submitLabel}
        </Button>
        <InlineStatus tone={state.ok ? 'success' : 'danger'}>
          {pending ? pendingText : (state.message ?? '')}
        </InlineStatus>
      </div>
    </form>
  );
}
